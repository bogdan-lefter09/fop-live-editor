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
