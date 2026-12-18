import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createWorkspaceViaUi, explorerItem, hasFop, launchApp, removeTempDirs, tmpDir } from '../helpers/electronApp';

test.afterAll(removeTempDirs);

test.describe('cancelling a generation (needs real FOP)', () => {
  test.skip(!hasFop, 'Set FOP_DIR, GSON_JAR and FOP_JAVA_HOME/JAVA_HOME to run');

  const stylesheet = (block: string) => `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="20mm"><fo:region-body/></fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body"><fo:block>${block}</fo:block></fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>
`;
  const QUICK = stylesheet('<xsl:value-of select="count(//i)"/>');
  // Nested loops over 400 items: runs far longer than this test
  const ENDLESS = stylesheet(
    '<xsl:for-each select="//i"><xsl:for-each select="//i"><xsl:for-each select="//i"><xsl:for-each select="//i">' +
    '<xsl:if test="position() = 0">x</xsl:if></xsl:for-each></xsl:for-each></xsl:for-each></xsl:for-each>');

  test('Cancel stops a running generation, keeps the previous preview, and the next generation works', async () => {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    await createWorkspaceViaUi(l, parent, 'ws');
    const ws = path.join(parent, 'ws');
    await l.page.getByLabel('Auto-generate').uncheck();
    fs.writeFileSync(path.join(ws, 'xml', 'doc.xml'), `<items>${'<i/>'.repeat(400)}</items>`);
    fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), QUICK);
    for (const folder of ['xml', 'xsl']) {
      await l.page.locator('.file-tree-item.folder', { hasText: folder }).first().click({ button: 'right' });
      await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();
    }
    await expect(explorerItem(l.page, 'doc.xsl')).toBeVisible();
    await l.page.locator('select:visible').nth(0).selectOption({ label: 'doc.xml' });
    await l.page.locator('select:visible').nth(1).selectOption({ label: 'doc.xsl' });

    const generate = l.page.getByRole('button', { name: 'Generate PDF' });
    const preview = l.page.locator('[aria-label="PDF Preview - ws"]');
    const cancel = l.page.getByRole('button', { name: 'Cancel' });

    await generate.click();
    await expect(preview).toBeVisible({ timeout: 60_000 });
    await expect(cancel).toHaveCount(0);

    fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), ENDLESS);
    await generate.click();
    await expect(l.page.getByText('Generating...')).toBeVisible();
    await l.page.waitForTimeout(1000);
    await cancel.click();
    await expect(l.page.getByText('Generating...')).toHaveCount(0, { timeout: 3000 });
    await expect(preview).toBeVisible();
    await expect(l.page.locator('.pdf-placeholder', { hasText: 'PDF Generation Failed' })).toHaveCount(0);

    fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), QUICK);
    const before = await preview.getAttribute('data-src');
    await generate.click();
    await expect.poll(() => preview.getAttribute('data-src'), { timeout: 60_000 }).not.toBe(before);
    await l.close();
  });
});

test.describe('the preview names what it shows (needs real FOP)', () => {
  test.skip(!hasFop, 'Set FOP_DIR, GSON_JAR and FOP_JAVA_HOME/JAVA_HOME to run');

  test('shows the XML and XSL of the PDF shown, until a generation with other files finishes', async () => {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    await createWorkspaceViaUi(l, parent, 'ws');
    await l.page.getByLabel('Auto-generate').uncheck();
    const header = l.page.getByLabel('Rendered from');
    const preview = l.page.locator('[aria-label="PDF Preview - ws"]');

    await l.page.locator('select:visible').nth(0).selectOption({ label: 'invoice.xml' });
    await l.page.locator('select:visible').nth(1).selectOption({ label: 'invoice.xsl' });
    await l.page.getByRole('button', { name: 'Generate PDF' }).click();
    await expect(preview).toBeVisible({ timeout: 60_000 });
    await expect(header).toHaveText('invoice.xml×invoice.xsl');

    // Selecting other files doesn't change what the preview shows, and says so
    await l.page.locator('select:visible').nth(0).selectOption({ label: 'sample.xml' });
    await l.page.locator('select:visible').nth(1).selectOption({ label: 'sample.xsl' });
    await expect(header).toContainText('invoice.xml×invoice.xsl');
    await expect(header).toContainText('other files selected; not generated yet');

    await l.page.getByRole('button', { name: 'Generate PDF' }).click();
    await expect(header).toHaveText('sample.xml×sample.xsl', { timeout: 60_000 });
    await l.close();
  });
});

test.describe('the preview keeps its view across regenerations (needs real FOP)', () => {
  test.skip(!hasFop, 'Set FOP_DIR, GSON_JAR and FOP_JAVA_HOME/JAVA_HOME to run');

  // Five pages, one block of text per page
  const PAGES = `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="20mm"><fo:region-body/></fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body">
          <xsl:for-each select="doc/p"><fo:block break-before="page" font-family="Helvetica">Page <xsl:value-of select="."/></fo:block></xsl:for-each>
        </fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>
`;

  test('keeps the zoom and the page after a regeneration', async () => {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    const warnings: string[] = [];
    l.page.on('console', m => { if (m.type() === 'warning' || m.type() === 'error') warnings.push(m.text()); });
    await createWorkspaceViaUi(l, parent, 'ws');
    const ws = path.join(parent, 'ws');
    await l.page.getByLabel('Auto-generate').uncheck();
    fs.writeFileSync(path.join(ws, 'xml', 'pages.xml'), '<doc><p>1</p><p>2</p><p>3</p><p>4</p><p>5</p></doc>');
    fs.writeFileSync(path.join(ws, 'xsl', 'pages.xsl'), PAGES);
    for (const folder of ['xml', 'xsl']) {
      await l.page.locator('.file-tree-item.folder', { hasText: folder }).first().click({ button: 'right' });
      await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();
    }
    await expect(explorerItem(l.page, 'pages.xsl')).toBeVisible();
    await l.page.locator('select:visible').nth(0).selectOption({ label: 'pages.xml' });
    await l.page.locator('select:visible').nth(1).selectOption({ label: 'pages.xsl' });

    const viewer = l.page.locator('[aria-label="PDF Preview - ws"]');
    const zoom = l.page.getByLabel('Zoom', { exact: true });
    const pageIndicator = l.page.getByLabel('Page', { exact: true });
    await l.page.getByRole('button', { name: 'Generate PDF' }).click();
    await expect(viewer).toHaveAttribute('data-shown', 'true', { timeout: 60_000 });
    await expect(pageIndicator).toHaveText('1 / 5');
    await expect(viewer.locator('.page[data-page-number="3"]')).toHaveCount(1);

    await l.page.getByRole('button', { name: 'Zoom in' }).click();
    await l.page.getByRole('button', { name: 'Zoom in' }).click();
    const zoomed = await zoom.textContent();
    // Scroll page 3 to the top
    await viewer.evaluate(el => {
      const page = el.querySelector('.page[data-page-number="3"]') as HTMLElement;
      el.scrollTop = page.offsetTop;
    });
    await expect(pageIndicator).toHaveText('3 / 5');
    const scrolled = await viewer.evaluate(el => el.scrollTop);

    const before = await viewer.getAttribute('data-src');
    await l.page.getByRole('button', { name: 'Generate PDF' }).click();
    await expect.poll(() => viewer.getAttribute('data-src'), { timeout: 60_000 }).not.toBe(before);
    await expect(viewer).toHaveAttribute('data-shown', 'true', { timeout: 60_000 });

    await expect(zoom).toHaveText(zoomed!);
    await expect(pageIndicator).toHaveText('3 / 5');
    expect(Math.abs((await viewer.evaluate(el => el.scrollTop)) - scrolled)).toBeLessThan(5);
    // The text is rendered (text layer), so the document really loaded
    await expect(viewer.getByText('Page 3')).toHaveCount(1);
    // pdf.js warns here about anything it can't render, such as a missing standard font
    expect(warnings.filter(w => !w.includes('Electron Security Warning'))).toEqual([]);
    await l.close();
  });
});

test.describe('links in the preview (needs real FOP)', () => {
  test.skip(!hasFop, 'Set FOP_DIR, GSON_JAR and FOP_JAVA_HOME/JAVA_HOME to run');

  const LINK = `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="20mm"><fo:region-body/></fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body">
          <fo:block font-size="30pt"><fo:basic-link external-destination="url('https://example.com/')">A web link</fo:basic-link></fo:block>
        </fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>
`;

  test('a web link opens in the default browser, and the app stays where it is', async () => {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    await l.app.evaluate(({ shell }) => {
      (globalThis as any).openedExternally = [];
      shell.openExternal = (async (url: string) => { (globalThis as any).openedExternally.push(url); }) as any;
    });
    await createWorkspaceViaUi(l, parent, 'ws');
    const ws = path.join(parent, 'ws');
    await l.page.getByLabel('Auto-generate').uncheck();
    fs.writeFileSync(path.join(ws, 'xml', 'link.xml'), '<doc/>');
    fs.writeFileSync(path.join(ws, 'xsl', 'link.xsl'), LINK);
    for (const folder of ['xml', 'xsl']) {
      await l.page.locator('.file-tree-item.folder', { hasText: folder }).first().click({ button: 'right' });
      await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();
    }
    await expect(explorerItem(l.page, 'link.xsl')).toBeVisible();
    await l.page.locator('select:visible').nth(0).selectOption({ label: 'link.xml' });
    await l.page.locator('select:visible').nth(1).selectOption({ label: 'link.xsl' });
    await l.page.getByRole('button', { name: 'Generate PDF' }).click();
    const viewer = l.page.locator('[aria-label="PDF Preview - ws"]');
    await expect(viewer).toHaveAttribute('data-shown', 'true', { timeout: 60_000 });

    const appUrl = l.page.url();
    const link = viewer.locator('.annotationLayer a[href="https://example.com/"]');
    await expect(link).toHaveAttribute('target', '_blank');
    await link.click();
    await expect.poll(() => l.app.evaluate(() => (globalThis as any).openedExternally)).toEqual(['https://example.com/']);
    expect(l.page.url()).toBe(appUrl);
    expect(l.app.windows()).toHaveLength(1);

    // A navigation started by the page itself is refused too
    await l.page.evaluate(() => { window.location.href = 'https://example.org/'; });
    await expect.poll(() => l.app.evaluate(() => (globalThis as any).openedExternally)).toEqual(['https://example.com/', 'https://example.org/']);
    expect(l.page.url()).toBe(appUrl);
    // Still the app (read directly: Playwright's locators wait for the cancelled navigation to finish)
    expect(await l.page.evaluate(() => document.querySelector('[aria-label="PDF Preview - ws"]') !== null)).toBe(true);
    await l.close();
  });
});
