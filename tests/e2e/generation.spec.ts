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
    const preview = l.page.locator('iframe[title="PDF Preview - ws"]');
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
    const before = await preview.getAttribute('src');
    await generate.click();
    await expect.poll(() => preview.getAttribute('src'), { timeout: 60_000 }).not.toBe(before);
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
    const preview = l.page.locator('iframe[title="PDF Preview - ws"]');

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
