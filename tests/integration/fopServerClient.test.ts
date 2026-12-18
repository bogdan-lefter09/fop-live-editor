import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { FopServerClient } from '../../src/main/fopServer';
import { fopDir, gsonJar, hasFopSetup, javaBin, javacBin, jars, serverSrc } from '../helpers/fopEnv';

// Timeouts, cancelling and recovery against the real FopServer. Needs the same setup as fopServer.test.ts.
const repoRoot = path.resolve(__dirname, '..', '..');
const examples = path.join(repoRoot, 'examples');
const usable = hasFopSetup();

const FO_PAGE = (body: string) => `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-height="29.7cm" page-width="21cm"><fo:region-body/></fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body"><fo:block>${body}</fo:block></fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
  <xsl:template name="recurse">
    <xsl:param name="n" select="0"/>
    <xsl:call-template name="recurse"><xsl:with-param name="n" select="$n + 1"/></xsl:call-template>
  </xsl:template>
  <xsl:template name="grow">
    <xsl:param name="s"/>
    <xsl:param name="n"/>
    <xsl:choose>
      <xsl:when test="$n &gt; 0">
        <xsl:call-template name="grow">
          <xsl:with-param name="s" select="concat($s, $s)"/>
          <xsl:with-param name="n" select="$n - 1"/>
        </xsl:call-template>
      </xsl:when>
      <xsl:otherwise><xsl:value-of select="string-length($s)"/></xsl:otherwise>
    </xsl:choose>
  </xsl:template>
</xsl:stylesheet>`;

describe.skipIf(!usable)('FopServerClient with the real FopServer (integration)', () => {
  let tmp: string;
  let client: FopServerClient;
  let timeoutMs = 60_000;
  const xml = (name: string) => path.join(tmp, name);

  const generate = (xmlPath: string, xslPath: string, key = 'w1') =>
    client.generate(key, { action: 'generate', xmlPath, xslPath, outputPath: path.join(tmp, `out-${Date.now()}-${Math.random()}.pdf`) });
  const invoice = (key = 'w1') => generate(path.join(examples, 'xml', 'invoice.xml'), path.join(examples, 'xsl', 'invoice.xsl'), key);

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fop-client-int-'));
    const classpath = [...jars(path.join(fopDir, 'build')), ...jars(path.join(fopDir, 'lib')), gsonJar].join(path.delimiter);
    execFileSync(javacBin, ['-cp', classpath, '-d', tmp, serverSrc], { stdio: 'pipe' });

    // Nested loops over 400 items: about 2.5e10 iterations, far longer than any timeout here
    fs.writeFileSync(xml('items.xml'), `<items>${'<i/>'.repeat(400)}</items>`);
    fs.writeFileSync(xml('slow.xsl'), FO_PAGE(
      '<xsl:for-each select="//i"><xsl:for-each select="//i"><xsl:for-each select="//i"><xsl:for-each select="//i">' +
      '<xsl:if test="position() = 0">x</xsl:if></xsl:for-each></xsl:for-each></xsl:for-each></xsl:for-each>'));
    fs.writeFileSync(xml('recursion.xsl'), FO_PAGE('<xsl:call-template name="recurse"/>'));
    // Doubles a string 40 times: far more than a 128 MB heap holds
    fs.writeFileSync(xml('memory.xsl'), FO_PAGE(
      '<xsl:call-template name="grow"><xsl:with-param name="s" select="\'0123456789\'"/><xsl:with-param name="n" select="40"/></xsl:call-template>'));

    client = new FopServerClient({
      launch: () => ({
        javaExe: javaBin,
        cwd: tmp,
        args: ['-Xmx128m', '-Djavax.xml.accessExternalStylesheet=all', '-cp', `${classpath}${path.delimiter}${tmp}`, 'FopServer'],
      }),
      timeoutMs: () => timeoutMs,
    });
    client.start();
    expect((await invoice()).kind).toBe('response'); // Warm up
  });

  afterAll(async () => {
    await client?.stop();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it('times out an endless stylesheet, restarts the server, and the next generation works', async () => {
    timeoutMs = 3000;
    try {
      const started = Date.now();
      const outcome = await generate(xml('items.xml'), xml('slow.xsl'));
      expect(outcome).toEqual({ kind: 'timeout', seconds: 3 });
      expect(Date.now() - started).toBeLessThan(10_000);
    } finally {
      timeoutMs = 60_000;
    }
    const next = await invoice();
    expect(next).toMatchObject({ kind: 'response', response: { status: 'success' } });
  });

  it('cancels a running generation within a couple of seconds, and the next generation works', async () => {
    const running = generate(xml('items.xml'), xml('slow.xsl'));
    await new Promise(resolve => setTimeout(resolve, 1000));
    const cancelledAt = Date.now();
    expect(client.cancel('w1')).toBe(true);
    expect(await running).toEqual({ kind: 'cancelled' });
    expect(Date.now() - cancelledAt).toBeLessThan(2000);
    expect((await invoice()).kind).toBe('response');
  });

  it('reports endless recursion as a stack overflow error, and the server keeps running', async () => {
    const outcome = await generate(xml('items.xml'), xml('recursion.xsl'));
    expect(outcome.kind).toBe('response');
    const response = (outcome as any).response;
    expect(response.status).toBe('error');
    expect(response.message).toMatch(/stack overflow/i);
    expect(response.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ severity: 'error', message: expect.stringMatching(/recursively/) })]));
    expect((await invoice()).kind).toBe('response');
  });

  it('reports a stack overflow while FOP renders deeply nested FO as an FO problem, with the FO to open', async () => {
    // The stylesheet copies FO that is nested 2000 blocks deep: XSLT copes, FOP's layout overflows
    const copy = xml('copy.xsl');
    fs.writeFileSync(copy, '<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform"><xsl:template match="/"><xsl:copy-of select="."/></xsl:template></xsl:stylesheet>');
    const deep = xml('deep.xml');
    fs.writeFileSync(deep, '<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format"><fo:layout-master-set>' +
      '<fo:simple-page-master master-name="A4" page-height="29.7cm" page-width="21cm"><fo:region-body/></fo:simple-page-master>' +
      '</fo:layout-master-set><fo:page-sequence master-reference="A4"><fo:flow flow-name="xsl-region-body">' +
      '<fo:block>'.repeat(2000) + 'x' + '</fo:block>'.repeat(2000) + '</fo:flow></fo:page-sequence></fo:root>');
    const outcome = await generate(deep, copy);
    expect(outcome.kind).toBe('response');
    const response = (outcome as any).response;
    expect(response.status).toBe('error');
    expect(response.diagnostics).toEqual([expect.objectContaining({ severity: 'error', source: 'fo', message: expect.stringMatching(/nested too deeply/) })]);
    expect(fs.existsSync(response.foPath)).toBe(true);
    expect((await invoice()).kind).toBe('response');
  });

  it('detects running out of memory, restarts the server, and the next generation works', async () => {
    const outcome = await generate(xml('items.xml'), xml('memory.xsl'));
    expect(outcome).toEqual({ kind: 'outOfMemory' });
    const next = await invoice();
    expect(next).toMatchObject({ kind: 'response', response: { status: 'success' } });
  });
});
