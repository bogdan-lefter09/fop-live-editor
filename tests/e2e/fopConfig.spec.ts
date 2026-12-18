import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createWorkspaceViaUi, explorerItem, hasFop, launchApp, Launched, removeTempDirs, tmpDir } from '../helpers/electronApp';

test.afterAll(removeTempDirs);

// Not committed to the repo; the app is Windows-only, so Windows' Arial is the test font
const systemFont = path.join(process.env.WINDIR || 'C:\\Windows', 'Fonts', 'arial.ttf');

test.describe('workspace FOP configuration (needs real FOP)', () => {
  test.skip(!hasFop, 'Set FOP_DIR, GSON_JAR and FOP_JAVA_HOME/JAVA_HOME to run');
  test.skip(!fs.existsSync(systemFont), 'Needs C:\\Windows\\Fonts\\arial.ttf');

  const STYLESHEET = `<?xml version="1.0"?>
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
          <fo:block font-family="Corporate"><xsl:value-of select="doc"/></fo:block>
        </fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>`;

  const FONT_CONFIG = `<?xml version="1.0"?>
<fop version="1.0">
  <renderers>
    <renderer mime="application/pdf">
      <fonts>
        <font embed-url="fonts/corporate.ttf">
          <font-triplet name="Corporate" style="normal" weight="normal"/>
        </font>
      </fonts>
    </renderer>
  </renderers>
</fop>`;

  const preview = (l: Launched) => l.page.locator('[aria-label="PDF Preview - ws"]');
  const previewFile = async (l: Launched) => {
    const src = await preview(l).getAttribute('data-src');
    return decodeURI(src!.replace('file:///', '').split('?')[0]);
  };
  // The registered TrueType font is embedded; FOP's fallback (Helvetica) is not
  const embedsFont = (file: string) => /\/FontFile2\b/.test(fs.readFileSync(file).toString('latin1'));

  async function setUp() {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    await createWorkspaceViaUi(l, parent, 'ws');
    const ws = path.join(parent, 'ws');

    fs.writeFileSync(path.join(ws, 'xml', 'doc.xml'), '<doc>Configured font</doc>');
    fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), STYLESHEET);
    // Files written right after the workspace is created can land before the explorer's watcher runs
    for (const folder of ['xml', 'xsl']) {
      await l.page.locator('.file-tree-item.folder', { hasText: folder }).first().click({ button: 'right' });
      await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();
    }
    await expect(explorerItem(l.page, 'doc.xsl')).toBeVisible();
    await l.page.locator('select:visible').nth(0).selectOption({ label: 'doc.xml' });
    await l.page.locator('select:visible').nth(1).selectOption({ label: 'doc.xsl' });
    return { l, ws };
  }

  const generate = (l: Launched) => l.page.getByRole('button', { name: 'Generate PDF' }).click();

  test('new workspaces get an example fop.xconf, and fonts it registers are used', async () => {
    const { l, ws } = await setUp();
    const config = path.join(ws, 'fop.xconf');
    expect(fs.readFileSync(config, 'utf-8')).toContain('<fop version="1.0">');

    // The example configures nothing: the font isn't known yet
    await generate(l);
    await expect(preview(l)).toBeVisible({ timeout: 60_000 });
    const before = await previewFile(l);
    expect(embedsFont(before)).toBe(false);

    // Register the font in the workspace's fop.xconf; the next generation uses it, no restart needed
    fs.mkdirSync(path.join(ws, 'fonts'));
    fs.copyFileSync(systemFont, path.join(ws, 'fonts', 'corporate.ttf'));
    fs.writeFileSync(config, FONT_CONFIG);
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(config, later, later);
    await generate(l);
    await expect.poll(() => previewFile(l), { timeout: 60_000 }).not.toBe(before);
    expect(embedsFont(await previewFile(l))).toBe(true);

    await l.page.getByRole('button', { name: 'Show Output / Errors' }).click();
    await expect(l.page.locator('.logs-content')).toContainText(`FOP config: ${config}`);
    await l.close();
  });

  test('an invalid fop.xconf fails with an error naming the file', async () => {
    const { l, ws } = await setUp();
    const config = path.join(ws, 'fop.xconf');
    fs.writeFileSync(config, '<?xml version="1.0"?>\n<fop version="1.0">\n  <renderers>\n</fop>');

    await generate(l);
    await expect(l.page.getByText('PDF Generation Failed')).toBeVisible({ timeout: 60_000 });
    await l.page.getByRole('button', { name: 'Show Output / Errors' }).click();
    await expect(l.page.locator('.logs-content')).toContainText(`Invalid FOP configuration file ${config}`);
    await l.close();
  });

  test('with auto-generate on, editing fop.xconf outside the app regenerates the PDF', async () => {
    const { l, ws } = await setUp();
    await expect(l.page.getByLabel('Auto-generate')).toBeChecked();
    await generate(l);
    await expect(preview(l)).toBeVisible({ timeout: 60_000 });
    const before = await previewFile(l);
    expect(embedsFont(before)).toBe(false);

    fs.mkdirSync(path.join(ws, 'fonts'));
    fs.copyFileSync(systemFont, path.join(ws, 'fonts', 'corporate.ttf'));
    fs.writeFileSync(path.join(ws, 'fop.xconf'), FONT_CONFIG);
    // No click on Generate: the change to the configuration alone triggers the regeneration
    await expect.poll(() => previewFile(l), { timeout: 60_000 }).not.toBe(before);
    await expect.poll(async () => embedsFont(await previewFile(l)), { timeout: 30_000 }).toBe(true);
    await l.close();
  });

  const clickOpenFopConfig = (l: Launched) => l.app.evaluate(({ Menu, BrowserWindow }) => {
    const file = Menu.getApplicationMenu()!.items.find(i => i.label === 'File')!;
    const item = file.submenu!.items.find(i => i.label === 'Open FOP Configuration')!;
    item.click(undefined, BrowserWindow.getAllWindows()[0], undefined as any);
  });

  test('File > Open FOP Configuration opens fop.xconf in the editor, creating it if missing', async () => {
    const { l, ws } = await setUp();
    const clickMenu = () => clickOpenFopConfig(l);

    await clickMenu();
    await expect(l.page.locator('.inner-tab.active .tab-name')).toHaveText('fop.xconf');
    await expect(l.page.locator('.monaco-editor .view-lines').first()).toContainText('FOP configuration for this workspace');

    // A workspace without one (created before fop.xconf support) gets the example written first
    await l.page.locator('.inner-tab.active .tab-close').click();
    fs.rmSync(path.join(ws, 'fop.xconf'));
    await clickMenu();
    await expect(l.page.locator('.inner-tab.active .tab-name')).toHaveText('fop.xconf');
    expect(fs.readFileSync(path.join(ws, 'fop.xconf'), 'utf-8')).toContain('<fop version="1.0">');
    await l.close();
  });

  test('a configuration file outside the workspace keeps its tab across workspace switches', async () => {
    const { l, ws } = await setUp();
    const shared = path.join(tmpDir('fop-e2e-shared-'), 'print.xconf');
    fs.writeFileSync(shared, '<?xml version="1.0"?>\n<fop version="1.0"/>\n<!-- shared print config -->');
    const settingsFile = path.join(ws, '.fop-editor-workspace.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
    fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, fopConfigFile: shared }, null, 2));

    await clickOpenFopConfig(l);
    await expect(l.page.locator('.inner-tab.active .tab-name')).toHaveText('print.xconf');

    // Switch to another workspace (the stubbed folder dialog still returns the same parent) and back
    await l.page.getByTitle('New Workspace').click();
    await l.page.getByPlaceholder('Enter workspace name...').fill('other');
    await l.page.getByRole('button', { name: 'Browse...' }).click();
    await l.page.getByRole('button', { name: 'Create Workspace' }).click();
    await expect(l.page.locator('.workspace-name:visible')).toHaveText('other');
    await l.page.locator('.workspace-tab-name', { hasText: /^ws$/ }).click();
    await expect(l.page.locator('.workspace-name:visible')).toHaveText('ws');

    // The tab is restored from its absolute path, not from the workspace folder
    await expect(l.page.locator('.inner-tab .tab-name', { hasText: 'print.xconf' })).toBeVisible();
    await l.page.locator('.inner-tab', { hasText: 'print.xconf' }).click();
    await expect(l.page.locator('.monaco-editor .view-lines').first()).toContainText('shared print config');
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf-8')).openFiles).toContain(shared);
    await l.close();
  });

  test('fopConfigFile in the workspace settings points to another configuration file', async () => {
    const { l, ws } = await setUp();
    fs.mkdirSync(path.join(ws, 'print', 'fonts'), { recursive: true });
    fs.copyFileSync(systemFont, path.join(ws, 'print', 'fonts', 'corporate.ttf'));
    // Paths inside it are relative to its own folder (print/)
    fs.writeFileSync(path.join(ws, 'print', 'print.xconf'), FONT_CONFIG);
    const settingsFile = path.join(ws, '.fop-editor-workspace.json');
    const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
    fs.writeFileSync(settingsFile, JSON.stringify({ ...settings, fopConfigFile: 'print/print.xconf' }, null, 2));

    await generate(l);
    await expect(preview(l)).toBeVisible({ timeout: 60_000 });
    expect(embedsFont(await previewFile(l))).toBe(true);
    // The app saving its settings (here: turning auto-generate off) keeps the hand-written key
    await l.page.getByLabel('Auto-generate').uncheck();
    await expect.poll(() => JSON.parse(fs.readFileSync(settingsFile, 'utf-8')).autoGenerate).toBe(false);
    expect(JSON.parse(fs.readFileSync(settingsFile, 'utf-8')).fopConfigFile).toBe('print/print.xconf');
    await l.close();
  });
});
