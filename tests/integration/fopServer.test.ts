import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChildProcessWithoutNullStreams, execFileSync, spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import zlib from 'zlib';
import { fopDir, gsonJar, hasFopSetup, javaBin, javacBin, jars as jarsIn, serverSrc } from '../helpers/fopEnv';

// Needs a real FOP 2.x install, a gson jar and a JDK (javac). Uses FOP_DIR / GSON_JAR / FOP_JAVA_HOME (or JAVA_HOME)
// when set, otherwise the bundled setup in assets/bundled. See tests/helpers/fopEnv.ts.
const repoRoot = path.resolve(__dirname, '..', '..');
const usable = hasFopSetup();
const bin = (name: string) => (name === 'javac' ? javacBin : javaBin);
const jars = jarsIn;

describe.skipIf(!usable)('FopServer (integration)', () => {
  let tmp: string;
  let proc: ChildProcessWithoutNullStreams;
  let nextId = 1;
  let buffer = '';
  const waiting: Array<{ match: (r: any) => boolean; resolve: (r: any) => void }> = [];
  const seen: any[] = [];

  function onData(chunk: Buffer) {
    buffer += chunk.toString();
    let idx;
    while ((idx = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, idx).trim();
      buffer = buffer.slice(idx + 1);
      if (!line.startsWith('RESPONSE:')) continue;
      const response = JSON.parse(line.slice('RESPONSE:'.length));
      // Keep the size of the raw reply line so tests can check what goes over stdout
      Object.defineProperty(response, 'rawLength', { value: line.length, enumerable: false });
      const w = waiting.findIndex(x => x.match(response));
      if (w >= 0) waiting.splice(w, 1)[0].resolve(response);
      else seen.push(response);
    }
  }

  function waitFor(match: (r: any) => boolean, timeoutMs = 60_000): Promise<any> {
    const earlier = seen.findIndex(match);
    if (earlier >= 0) return Promise.resolve(seen.splice(earlier, 1)[0]);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('Timed out waiting for FopServer response')), timeoutMs);
      waiting.push({ match, resolve: r => { clearTimeout(t); resolve(r); } });
    });
  }

  async function send(command: Record<string, unknown>) {
    const requestId = nextId++;
    const reply = waitFor(r => r.requestId === requestId);
    proc.stdin.write(JSON.stringify({ ...command, requestId }) + '\n');
    return reply;
  }

  async function startServer() {
    buffer = '';
    seen.length = 0;
    const classpath = [...jars(path.join(fopDir, 'build')), ...jars(path.join(fopDir, 'lib')), gsonJar, tmp].join(path.delimiter);
    proc = spawn(bin('java'), ['-Djavax.xml.accessExternalStylesheet=all', '-cp', classpath, 'FopServer'], { cwd: tmp });
    proc.stdout.on('data', onData);
    const ready = await waitFor(r => r.status === 'ready');
    expect(ready.status).toBe('ready');
  }

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fop-int-'));
    const classpath = [...jars(path.join(fopDir, 'build')), ...jars(path.join(fopDir, 'lib')), gsonJar].join(path.delimiter);
    execFileSync(bin('javac'), ['-cp', classpath, '-d', tmp, serverSrc], { stdio: 'pipe' });
    await startServer();
  });

  afterAll(async () => {
    if (proc && proc.exitCode === null) {
      const exited = new Promise(resolve => proc.once('exit', resolve));
      proc.kill();
      await exited;
    }
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  const examples = path.join(repoRoot, 'examples');
  const fixtures = path.join(repoRoot, 'tests', 'fixtures');
  const generate = (xml: string, xsl: string, name: string) =>
    send({ action: 'generate', xmlPath: xml, xslPath: xsl, outputPath: path.join(tmp, name), workingDir: path.dirname(xsl) });

  it('answers ping', async () => {
    expect((await send({ action: 'ping' })).status).toBe('pong');
  });

  it('generates a valid PDF from the example invoice', async () => {
    const res = await generate(path.join(examples, 'xml', 'invoice.xml'), path.join(examples, 'xsl', 'invoice.xsl'), 'invoice.pdf');
    expect(res.status).toBe('success');
    const pdf = fs.readFileSync(path.join(tmp, 'invoice.pdf'));
    expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    expect(pdf.length).toBeGreaterThan(1000);
  });

  it('does not send the PDF bytes back over stdout', async () => {
    const res = await generate(path.join(examples, 'xml', 'invoice.xml'), path.join(examples, 'xsl', 'invoice.xsl'), 'small-reply.pdf');
    expect(res.status).toBe('success');
    expect(res).not.toHaveProperty('pdfData');
    const pdfSize = fs.statSync(path.join(tmp, 'small-reply.pdf')).size;
    // The reply only carries status, message and paths, so it stays small and doesn't grow with the PDF
    expect(res.rawLength).toBeLessThan(1000);
    expect(res.rawLength).toBeLessThan(pdfSize);
  });

  it('regenerates when the output already exists (repeat requests on one JVM)', async () => {
    const xml = path.join(examples, 'xml', 'sample.xml');
    const xsl = path.join(examples, 'xsl', 'sample.xsl');
    expect((await generate(xml, xsl, 'again.pdf')).status).toBe('success');
    expect((await generate(xml, xsl, 'again.pdf')).status).toBe('success');
  });

  it('reports malformed XML as an error and stays alive', async () => {
    const res = await generate(path.join(fixtures, 'broken.xml'), path.join(examples, 'xsl', 'sample.xsl'), 'bad1.pdf');
    expect(res.status).toBe('error');
    expect(res.message).toBeTruthy();
    expect((await send({ action: 'ping' })).status).toBe('pong');
  });

  it('reports a broken stylesheet as an error', async () => {
    const res = await generate(path.join(examples, 'xml', 'sample.xml'), path.join(fixtures, 'broken.xsl'), 'bad2.pdf');
    expect(res.status).toBe('error');
  });

  it('reports missing input files as an error', async () => {
    const res = await generate(path.join(tmp, 'missing.xml'), path.join(examples, 'xsl', 'sample.xsl'), 'bad3.pdf');
    expect(res.status).toBe('error');
  });

  it('rejects unknown actions without crashing', async () => {
    expect((await send({ action: 'bogus' })).status).toBe('error');
    expect((await send({ action: 'ping' })).status).toBe('pong');
  });

  describe('relative resources', () => {
    // Builds a workspace (xml/ + xsl/ + xsl/images/logo.png) outside the server's working directory.
    // The stylesheet references the image by a path relative to the xsl folder, like users do.
    function makeWorkspace(name: string, imageWidth: number) {
      const ws = path.join(tmp, 'workspaces', name);
      fs.mkdirSync(path.join(ws, 'xml'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'xsl', 'images'), { recursive: true });
      fs.writeFileSync(path.join(ws, 'xml', 'doc.xml'), '<doc><title>Hello</title></doc>');
      fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="20mm">
          <fo:region-body/>
        </fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body">
          <fo:block><fo:external-graphic src="images/logo.png"/></fo:block>
          <fo:block><xsl:value-of select="doc/title"/></fo:block>
        </fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>`);
      writePng(path.join(ws, 'xsl', 'images', 'logo.png'), imageWidth, 1);
      return ws;
    }

    const generateIn = (ws: string, name: string) =>
      send({
        action: 'generate',
        xmlPath: path.join(ws, 'xml', 'doc.xml'),
        xslPath: path.join(ws, 'xsl', 'doc.xsl'),
        outputPath: path.join(tmp, name),
        // What the app sends: the workspace's xsl folder
        workingDir: path.join(ws, 'xsl'),
      });

    // Widths of the image XObjects in a PDF written by FOP (their dictionaries are not compressed)
    const imageWidths = (pdfName: string) =>
      [...fs.readFileSync(path.join(tmp, pdfName)).toString('latin1').matchAll(/\/Subtype\s*\/Image[\s\S]{0,200}?\/Width\s+(\d+)/g)]
        .map(m => Number(m[1]));

    it('resolves fo:external-graphic relative to the workspace, not the server folder', async () => {
      // The server runs in tmp, so a relative "images/logo.png" only works if the workspace is the base
      const ws = makeWorkspace('ws-a', 3);
      expect(fs.existsSync(path.join(tmp, 'images', 'logo.png'))).toBe(false);
      const res = await generateIn(ws, 'rel-a.pdf');
      expect(res.status).toBe('success');
      expect(imageWidths('rel-a.pdf')).toEqual([3]);
    });

    it('uses each workspace\'s own image when two workspaces use the same relative path', async () => {
      const a = makeWorkspace('ws-b1', 4);
      const b = makeWorkspace('ws-b2', 5);
      expect((await generateIn(a, 'rel-b1.pdf')).status).toBe('success');
      expect((await generateIn(b, 'rel-b2.pdf')).status).toBe('success');
      expect((await generateIn(a, 'rel-b1-again.pdf')).status).toBe('success');
      expect(imageWidths('rel-b1.pdf')).toEqual([4]);
      expect(imageWidths('rel-b2.pdf')).toEqual([5]);
      expect(imageWidths('rel-b1-again.pdf')).toEqual([4]);
    });

    it('picks up an image that changed on disk since the last generation', async () => {
      const ws = makeWorkspace('ws-c', 6);
      expect((await generateIn(ws, 'rel-c1.pdf')).status).toBe('success');
      writePng(path.join(ws, 'xsl', 'images', 'logo.png'), 7, 1);
      expect((await generateIn(ws, 'rel-c2.pdf')).status).toBe('success');
      expect(imageWidths('rel-c1.pdf')).toEqual([6]);
      expect(imageWidths('rel-c2.pdf')).toEqual([7]);
    });
  });

  describe('FOP configuration file (fop.xconf)', () => {
    // A TrueType font to register; not committed to the repo, so these tests need Windows' Arial
    const systemFont = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'arial.ttf');
    const hasFont = fs.existsSync(systemFont);

    // Workspace whose stylesheet uses font-family="WorkspaceFont" and a relative image, with the font in fonts/
    function makeWorkspace(name: string) {
      const ws = path.join(tmp, 'config-workspaces', name);
      fs.mkdirSync(path.join(ws, 'xml'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'xsl', 'images'), { recursive: true });
      fs.mkdirSync(path.join(ws, 'fonts'), { recursive: true });
      if (hasFont) fs.copyFileSync(systemFont, path.join(ws, 'fonts', 'workspace.ttf'));
      fs.writeFileSync(path.join(ws, 'xml', 'doc.xml'), '<doc><title>Hello</title></doc>');
      fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="20mm">
          <fo:region-body/>
        </fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body">
          <fo:block><fo:external-graphic src="images/logo.png"/></fo:block>
          <fo:block font-family="WorkspaceFont"><xsl:value-of select="doc/title"/></fo:block>
        </fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>`);
      writePng(path.join(ws, 'xsl', 'images', 'logo.png'), 9, 1);
      return ws;
    }

    // Registers fonts/workspace.ts as "WorkspaceFont", with a path relative to the configuration file
    const fontConfig = (extra = '') => `<?xml version="1.0"?>
<fop version="1.0">${extra}
  <renderers>
    <renderer mime="application/pdf">
      <fonts>
        <font embed-url="fonts/workspace.ttf">
          <font-triplet name="WorkspaceFont" style="normal" weight="normal"/>
        </font>
      </fonts>
    </renderer>
  </renderers>
</fop>`;
    const emptyConfig = '<?xml version="1.0"?>\n<fop version="1.0"/>';

    const generateWith = (ws: string, name: string, configPath?: string) =>
      send({
        action: 'generate',
        xmlPath: path.join(ws, 'xml', 'doc.xml'),
        xslPath: path.join(ws, 'xsl', 'doc.xsl'),
        outputPath: path.join(tmp, name),
        workingDir: path.join(ws, 'xsl'),
        configPath,
      });

    const pdfText = (name: string) => fs.readFileSync(path.join(tmp, name)).toString('latin1');
    // A TrueType font program embedded in the PDF (the registered font); Helvetica, FOP's fallback, has none
    const embedsFont = (name: string) => /\/FontFile2\b/.test(pdfText(name));
    const imageWidths = (name: string) =>
      [...pdfText(name).matchAll(/\/Subtype\s*\/Image[\s\S]{0,200}?\/Width\s+(\d+)/g)].map(m => Number(m[1]));

    it.skipIf(!hasFont)('uses the fonts registered in the configuration, resolved against its folder', async () => {
      const ws = makeWorkspace('cfg-font');
      const config = path.join(ws, 'fop.xconf');
      fs.writeFileSync(config, fontConfig());

      expect((await generateWith(ws, 'cfg-none.pdf')).status).toBe('success');
      expect(embedsFont('cfg-none.pdf')).toBe(false);

      const res = await generateWith(ws, 'cfg-font.pdf', config);
      expect(res.status).toBe('success');
      expect(embedsFont('cfg-font.pdf')).toBe(true);
      // Images in the FO still resolve against the xsl folder
      expect(imageWidths('cfg-font.pdf')).toEqual([9]);
    });

    it.skipIf(!hasFont)('registers a whole font folder given relative to the configuration file', async () => {
      const ws = makeWorkspace('cfg-dir');
      const config = path.join(ws, 'fop.xconf');
      // Fonts found in a folder are registered under their own family name, Arial here
      fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), fs.readFileSync(path.join(ws, 'xsl', 'doc.xsl'), 'utf-8').replace('WorkspaceFont', 'Arial'));
      fs.writeFileSync(config, `<?xml version="1.0"?>
<fop version="1.0"><renderers><renderer mime="application/pdf"><fonts>
  <directory>fonts</directory>
</fonts></renderer></renderers></fop>`);
      expect((await generateWith(ws, 'cfg-dir.pdf', config)).status).toBe('success');
      expect(embedsFont('cfg-dir.pdf')).toBe(true);
    });

    it.skipIf(!hasFont)('picks up changes to the configuration file without a restart', async () => {
      const ws = makeWorkspace('cfg-edit');
      const config = path.join(ws, 'fop.xconf');
      fs.writeFileSync(config, emptyConfig);
      expect((await generateWith(ws, 'cfg-edit1.pdf', config)).status).toBe('success');
      expect(embedsFont('cfg-edit1.pdf')).toBe(false);

      fs.writeFileSync(config, fontConfig());
      // A later timestamp, even if the file system's clock resolution is coarse
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(config, later, later);
      expect((await generateWith(ws, 'cfg-edit2.pdf', config)).status).toBe('success');
      expect(embedsFont('cfg-edit2.pdf')).toBe(true);
    });

    it('resolves a relative <base> against the configuration file', async () => {
      const ws = makeWorkspace('cfg-base');
      // The image is found through <base>assets/</base> (next to fop.xconf), not the xsl folder
      fs.mkdirSync(path.join(ws, 'assets', 'images'), { recursive: true });
      writePng(path.join(ws, 'assets', 'images', 'logo.png'), 11, 1);
      fs.rmSync(path.join(ws, 'xsl', 'images'), { recursive: true });
      const config = path.join(ws, 'fop.xconf');
      fs.writeFileSync(config, '<?xml version="1.0"?>\n<fop version="1.0"><base>assets/</base></fop>');
      expect((await generateWith(ws, 'cfg-base.pdf', config)).status).toBe('success');
      expect(imageWidths('cfg-base.pdf')).toEqual([11]);
    });

    // Windows' own sRGB profile; not committed to the repo
    const srgbProfile = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'spool', 'drivers', 'color', 'sRGB Color Space Profile.icm');

    it.skipIf(!fs.existsSync(srgbProfile))('resolves a relative <output-profile> against the configuration file, not the xsl folder', async () => {
      const ws = makeWorkspace('cfg-icc');
      fs.mkdirSync(path.join(ws, 'icc'));
      fs.copyFileSync(srgbProfile, path.join(ws, 'icc', 'sRGB.icc'));
      const config = path.join(ws, 'fop.xconf');
      const withProfile = (file: string) => `<?xml version="1.0"?>
<fop version="1.0"><renderers><renderer mime="application/pdf">
  <output-profile>${file}</output-profile>
</renderer></renderers></fop>`;

      fs.writeFileSync(config, withProfile('icc/sRGB.icc'));
      const res = await generateWith(ws, 'cfg-icc.pdf', config);
      expect(res.status, res.message).toBe('success');

      // The profile really is read: one that doesn't exist next to the configuration fails
      fs.writeFileSync(config, withProfile('icc/missing.icc'));
      const later = new Date(Date.now() + 5000);
      fs.utimesSync(config, later, later);
      const missing = await generateWith(ws, 'cfg-icc-missing.pdf', config);
      expect(missing.status).toBe('error');
      expect(missing.message).toContain('missing.icc');
    });

    it('reports an invalid configuration file by name and line, and stays alive', async () => {
      const ws = makeWorkspace('cfg-bad');
      const config = path.join(ws, 'fop.xconf');
      fs.writeFileSync(config, '<?xml version="1.0"?>\n<fop version="1.0">\n  <renderers>\n</fop>');
      const res = await generateWith(ws, 'cfg-bad.pdf', config);
      expect(res.status).toBe('error');
      expect(res.message).toContain('Invalid FOP configuration file');
      expect(res.message).toContain(config);
      expect(res.message).toMatch(/line 4/);
      expect((await send({ action: 'ping' })).status).toBe('pong');
    });

    it('reports a missing configuration file', async () => {
      const ws = makeWorkspace('cfg-missing');
      const res = await generateWith(ws, 'cfg-missing.pdf', path.join(ws, 'nope.xconf'));
      expect(res.status).toBe('error');
      expect(res.message).toContain('FOP configuration file not found');
    });
  });

  describe('the generated FO file', () => {
    const write = (name: string, content: string) => {
      const dir = path.join(tmp, 'fofile');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
      return path.join(dir, name);
    };
    // Text and attributes that a serializer could easily change: escapes, quotes, line breaks, and two
    // inlines with nothing between them, where added whitespace would show up in the PDF as a space
    const xsl = () => write('fo.xsl', `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:output method="xml" indent="yes"/>
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="20mm"><fo:region-body/></fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body">
          <fo:block id="b1" role="{doc/@role}"><fo:inline>a</fo:inline><fo:inline>b</fo:inline><xsl:value-of select="doc"/></fo:block>
        </fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>`);
    const xml = () => write('fo.xml', '<doc role="say &quot;hi&quot;&#10;twice"> c &amp; &lt;d&gt;&#13;</doc>');

    it('writes the FO next to the PDF, one element per line, and reports its path', async () => {
      const res = await send({ action: 'generate', xmlPath: xml(), xslPath: xsl(), outputPath: path.join(tmp, 'fo-next.pdf') });
      expect(res.status).toBe('success');
      const fo = path.join(tmp, 'fo-next.fo');
      expect(path.resolve(res.foPath).toLowerCase()).toBe(fo.toLowerCase());
      const text = fs.readFileSync(fo, 'utf8');
      expect(text.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
      const lines = text.split('\n');
      for (const name of ['fo:root', 'fo:layout-master-set', 'fo:simple-page-master', 'fo:page-sequence', 'fo:flow']) {
        expect(lines.filter(l => l.includes(`<${name}`))).toHaveLength(1);
      }
      expect(lines.length).toBeGreaterThan(8);
    });

    it('keeps the content exactly: line breaks go only inside tags', async () => {
      const res = await send({ action: 'generate', xmlPath: xml(), xslPath: xsl(), outputPath: path.join(tmp, 'fo-exact.pdf') });
      expect(res.status).toBe('success');
      const text = fs.readFileSync(path.join(tmp, 'fo-exact.fo'), 'utf8');
      // Nothing between the two inlines and the text, despite indent="yes" in the stylesheet
      expect(text).toContain('>a</fo:inline\n');
      const block = text.slice(text.indexOf('<fo:block'), text.indexOf('</fo:block'));
      expect(block.replace(/<[^>]*>/g, '')).toBe('ab c &amp; &lt;d&gt;&#13;');
      expect(block).toContain('role="say &quot;hi&quot;&#10;twice"');
    });

    it('writes the FO where the request says', async () => {
      const foPath = path.join(tmp, 'elsewhere', 'chosen.fo');
      fs.mkdirSync(path.dirname(foPath), { recursive: true });
      const res = await send({ action: 'generate', xmlPath: xml(), xslPath: xsl(), outputPath: path.join(tmp, 'fo-chosen.pdf'), foPath });
      expect(res.status).toBe('success');
      expect(fs.existsSync(foPath)).toBe(true);
      expect(fs.existsSync(path.join(tmp, 'fo-chosen.fo'))).toBe(false);
    });
  });

  describe('diagnostics (errors and warnings with their location)', () => {
    const dir = () => path.join(tmp, 'diag');
    const file = (name: string, content: string) => {
      fs.mkdirSync(dir(), { recursive: true });
      fs.writeFileSync(path.join(dir(), name), content);
      return path.join(dir(), name);
    };
    const run = (xml: string, xsl: string, out: string) =>
      send({ action: 'generate', xmlPath: xml, xslPath: xsl, outputPath: path.join(tmp, out), workingDir: path.dirname(xsl) });
    const sameFile = (a: string | undefined, b: string) => !!a && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

    // An FO stylesheet whose flow contains `body`
    const foStylesheet = (body: string) => `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="20mm"><fo:region-body/></fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body">${body}</fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>`;
    const okXml = () => file('ok.xml', '<?xml version="1.0"?>\n<doc><title>Hello</title></doc>\n');
    const okXsl = () => file('ok.xsl', foStylesheet('<fo:block><xsl:value-of select="doc/title"/></fo:block>'));

    // No exception class names or FOP's "(No context info available)" in what users read
    const expectCleanMessages = (diagnostics: any[]) => {
      for (const d of diagnostics) {
        expect(d.message).not.toMatch(/^(javax|java|com|org)\.[\w.]+(Exception|Error)/);
        expect(d.message).not.toContain('No context info available');
      }
    };

    it('locates a malformed input XML at its line and column', async () => {
      const xml = file('broken.xml', '<?xml version="1.0"?>\n<doc>\n  <title>Hi</title>\n  <unclosed>\n</doc>\n');
      const res = await run(xml, okXsl(), 'd-xml.pdf');
      expect(res.status).toBe('error');
      expect(res.diagnostics).toHaveLength(1);
      const [d] = res.diagnostics;
      expect(d).toMatchObject({ severity: 'error', source: 'xml', line: 5 });
      expect(sameFile(d.file, xml)).toBe(true);
      expect(d.column).toBeGreaterThan(0);
      expect(d.message).toContain('unclosed');
      expectCleanMessages(res.diagnostics);
    });

    it('locates a stylesheet that is not well-formed', async () => {
      const xsl = file('notwf.xsl', '<?xml version="1.0"?>\n<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">\n  <xsl:template match="/">\n    <out>\n  </xsl:template>\n</xsl:stylesheet>\n');
      const res = await run(okXml(), xsl, 'd-notwf.pdf');
      expect(res.status).toBe('error');
      // Only the real error, not also a generic "Could not compile stylesheet"
      expect(res.diagnostics).toHaveLength(1);
      expect(res.diagnostics[0]).toMatchObject({ severity: 'error', source: 'xslt', line: 5 });
      expect(sameFile(res.diagnostics[0].file, xsl)).toBe(true);
    });

    it('locates an invalid XPath expression in the stylesheet', async () => {
      const xsl = file('badexpr.xsl', foStylesheet('\n<fo:block><xsl:value-of select="concat(" /></fo:block>'));
      const res = await run(okXml(), xsl, 'd-xpath.pdf');
      expect(res.status).toBe('error');
      const located = res.diagnostics.filter((d: any) => sameFile(d.file, xsl));
      expect(located.length).toBeGreaterThan(0);
      // foStylesheet puts the flow on line 9; the expression is on the line after
      expect(located.every((d: any) => d.line === 10 && d.severity === 'error')).toBe(true);
      expectCleanMessages(res.diagnostics);
    });

    it('locates an error in an imported stylesheet in that file', async () => {
      const imported = file('imported.xsl', '<?xml version="1.0"?>\n<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">\n  <xsl:template name="t">\n    <oops>\n  </xsl:template>\n</xsl:stylesheet>\n');
      const importer = file('importer.xsl', '<?xml version="1.0"?>\n<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">\n  <xsl:import href="imported.xsl"/>\n  <xsl:template match="/"><xsl:call-template name="t"/></xsl:template>\n</xsl:stylesheet>\n');
      const res = await run(okXml(), importer, 'd-import.pdf');
      expect(res.status).toBe('error');
      expect(res.diagnostics.some((d: any) => sameFile(d.file, imported) && d.line === 5)).toBe(true);
    });

    it('locates invalid FO in the generated FO file', async () => {
      const res = await run(okXml(), file('badfo.xsl', foStylesheet('<fo:block>x</fo:block><fo:block><fo:bogus/></fo:block>')), 'd-fo.pdf');
      expect(res.status).toBe('error');
      expect(res.diagnostics).toHaveLength(1);
      const [d] = res.diagnostics;
      expect(d).toMatchObject({ severity: 'error', source: 'fo' });
      expect(d.message).toContain('fo:bogus');
      expect(d.message).not.toMatch(/See position/);
      // The FO was written next to the PDF; the error points at the line with fo:bogus in it
      const fo = path.join(tmp, 'd-fo.fo');
      expect(sameFile(d.file, fo)).toBe(true);
      expect(sameFile(res.foPath, fo)).toBe(true);
      const lines = fs.readFileSync(fo, 'utf8').split('\n');
      expect(lines[d.line - 1]).toContain('<fo:bogus');
      expect(d.column).toBeGreaterThan(0);
      expectCleanMessages(res.diagnostics);
    });

    it('locates FOP warnings in the generated FO file', async () => {
      const xsl = file('overflow.xsl', foStylesheet(
        '<fo:block>x</fo:block><fo:block><fo:inline-container width="5mm"><fo:block>Averyveryverylongwordthatcannotfitinthereatalllllllllll</fo:block></fo:inline-container></fo:block>'));
      const res = await run(okXml(), xsl, 'd-overflow.pdf');
      expect(res.status).toBe('success');
      const fo = path.join(tmp, 'd-overflow.fo');
      const located = res.diagnostics.filter((d: any) => d.severity === 'warning' && sameFile(d.file, fo));
      expect(located.length).toBeGreaterThan(0);
      const lines = fs.readFileSync(fo, 'utf8').split('\n');
      expect(located.every((d: any) => d.line >= 1 && d.line <= lines.length)).toBe(true);
    });

    it('reports FOP warnings and xsl:message while still generating the PDF', async () => {
      const xsl = file('warn.xsl', foStylesheet(
        '<fo:block font-family="NoSuchFont"><xsl:message>note from the stylesheet</xsl:message>x</fo:block>' +
        '<fo:block><fo:inline-container width="5mm"><fo:block>Averyveryverylongwordthatcannotfitinthereatalllllllllll</fo:block></fo:inline-container></fo:block>'));
      const res = await run(okXml(), xsl, 'd-warn.pdf');
      expect(res.status).toBe('success');
      expect(fs.readFileSync(path.join(tmp, 'd-warn.pdf')).subarray(0, 4).toString()).toBe('%PDF');
      expect(res.diagnostics.every((d: any) => d.severity === 'warning')).toBe(true);
      const messages = res.diagnostics.map((d: any) => d.message).join('\n');
      expect(messages).toContain('NoSuchFont');
      expect(messages).toMatch(/overflows/i);
      expect(messages).toContain('note from the stylesheet');
      expectCleanMessages(res.diagnostics);
    });

    it('does not report a partial FO when the stylesheet fails', async () => {
      const xsl = file('runtime.xsl', foStylesheet('<fo:block><xsl:value-of select="document(\'missing.xml\')/x"/><xsl:message terminate="yes">stop</xsl:message></fo:block>'));
      const res = await run(okXml(), xsl, 'd-partial.pdf');
      expect(res.status).toBe('error');
      expect(res.foPath).toBeUndefined();
      expect(res.diagnostics.every((d: any) => d.source !== 'fo')).toBe(true);
    });

    it('sends no diagnostics for a clean generation', async () => {
      const res = await run(okXml(), okXsl(), 'd-ok.pdf');
      expect(res.status).toBe('success');
      expect(res.diagnostics).toEqual([]);
    });

    it('reports each repeated warning once', async () => {
      const blocks = Array.from({ length: 5 }, () => '<fo:block font-family="NoSuchFont">x</fo:block>').join('');
      const res = await run(okXml(), file('repeat.xsl', foStylesheet(blocks)), 'd-repeat.pdf');
      expect(res.diagnostics.filter((d: any) => d.message.includes('NoSuchFont'))).toHaveLength(1);
    });
  });

  it('shuts down on request and can be started again', async () => {
    const exited = new Promise<number | null>(resolve => proc.once('exit', code => resolve(code)));
    expect((await send({ action: 'shutdown' })).status).toBe('shutdown');
    expect(await exited).toBe(0);
    await startServer();
    expect((await send({ action: 'ping' })).status).toBe('pong');
  });
});

describe('FopServer prerequisites', () => {
  it.skipIf(usable)('is skipped: set FOP_DIR (+ GSON_JAR, JDK with javac) to run the integration tests', () => {
    expect(usable).toBe(false);
  });
});




// Writes a solid grey 8-bit greyscale PNG of the given size
function writePng(file: string, width: number, height: number) {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc32 = (buf: Buffer) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const rows = Buffer.concat(Array.from({ length: height }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(width, 0x80)])));
  fs.writeFileSync(file, Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]));
}
