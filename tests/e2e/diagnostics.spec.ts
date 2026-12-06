import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createWorkspaceViaUi, explorerItem, hasFop, launchApp, Launched, removeTempDirs, tmpDir } from '../helpers/electronApp';

test.afterAll(removeTempDirs);

test.describe('errors and warnings at their file and line (needs real FOP)', () => {
  test.skip(!hasFop, 'Set FOP_DIR, GSON_JAR and FOP_JAVA_HOME/JAVA_HOME to run');

  const stylesheet = (block: string) => `<?xml version="1.0"?>
<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform" xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <xsl:template match="/">
    <fo:root>
      <fo:layout-master-set>
        <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="20mm"><fo:region-body/></fo:simple-page-master>
      </fo:layout-master-set>
      <fo:page-sequence master-reference="A4">
        <fo:flow flow-name="xsl-region-body">
          ${block}
        </fo:flow>
      </fo:page-sequence>
    </fo:root>
  </xsl:template>
</xsl:stylesheet>
`;
  // Line 10 of stylesheet(): an XPath expression that doesn't parse
  const BROKEN = stylesheet('<fo:block><xsl:value-of select="concat(" /></fo:block>');
  const FIXED = stylesheet('<fo:block><xsl:value-of select="doc"/></fo:block>');
  const WARNING = stylesheet('<fo:block font-family="NoSuchFont"><xsl:value-of select="doc"/></fo:block>');

  const problems = (l: Launched) => l.page.getByRole('list', { name: 'Problems' });
  const markers = (l: Launched) =>
    l.page.evaluate(() => (window as any).monaco.editor.getModelMarkers({ owner: 'fop-generation' })
      .map((m: any) => ({ line: m.startLineNumber, severity: m.severity })));

  async function setUp() {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    await createWorkspaceViaUi(l, parent, 'ws');
    const ws = path.join(parent, 'ws');
    // Auto-generate would regenerate on every file write below; these tests generate explicitly
    await l.page.getByLabel('Auto-generate').uncheck();
    fs.writeFileSync(path.join(ws, 'xml', 'doc.xml'), '<doc>Hello</doc>');
    fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), BROKEN);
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

  test('lists a stylesheet error with its location, opens it, and marks the line', async () => {
    const { l, ws } = await setUp();

    await generate(l);
    await expect(l.page.locator('.pdf-placeholder', { hasText: 'PDF Generation Failed' })).toBeVisible({ timeout: 60_000 });
    // The Output panel opens by itself and lists the problem at its location
    const located = problems(l).getByRole('button', { name: /xsl\/doc\.xsl:10/ }).first();
    await expect(located).toBeVisible();

    // Clicking it opens the file with the cursor on that line, which is marked as an error
    await located.click();
    await expect(l.page.locator('.inner-tab.active .tab-name')).toHaveText('doc.xsl');
    await expect.poll(() => l.page.evaluate(() => (window as any).monaco.editor.getEditors()[0].getPosition().lineNumber)).toBe(10);
    await expect.poll(() => markers(l)).toContainEqual({ line: 10, severity: 8 });

    // After fixing the stylesheet, the next generation clears the problems and the markers
    fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), FIXED);
    await generate(l);
    await expect(l.page.locator('iframe[title="PDF Preview - ws"]')).toBeVisible({ timeout: 60_000 });
    await expect(problems(l)).toHaveCount(0);
    await expect.poll(() => markers(l)).toEqual([]);
    await l.close();
  });

  test('marks a file that is opened after the generation', async () => {
    const { l } = await setUp();
    await generate(l);
    await expect(l.page.locator('.pdf-placeholder', { hasText: 'PDF Generation Failed' })).toBeVisible({ timeout: 60_000 });
    expect(await markers(l)).toEqual([]);
    await explorerItem(l.page, 'doc.xsl').click();
    await expect.poll(() => markers(l)).toContainEqual({ line: 10, severity: 8 });
    await l.close();
  });

  test('marks a file opened from the problems list after all tabs were closed', async () => {
    const { l } = await setUp();
    // Mount the editor once, then close every tab so it unmounts
    await explorerItem(l.page, 'doc.xml').click();
    await expect(l.page.locator('.monaco-editor .view-lines')).toBeVisible({ timeout: 30_000 });
    await l.page.locator('.inner-tab', { hasText: 'doc.xml' }).locator('.tab-close').click();
    await expect(l.page.locator('.inner-tab')).toHaveCount(0);

    await generate(l);
    await expect(l.page.locator('.pdf-placeholder', { hasText: 'PDF Generation Failed' })).toBeVisible({ timeout: 60_000 });
    await problems(l).getByRole('button', { name: /xsl\/doc\.xsl:10/ }).first().click();
    await expect(l.page.locator('.inner-tab.active .tab-name')).toHaveText('doc.xsl');
    await expect.poll(() => markers(l)).toContainEqual({ line: 10, severity: 8 });
    await l.close();
  });

  test('opens an FOP error in the generated FO, read-only, at its line', async () => {
    const { l, ws } = await setUp();
    fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), stylesheet('<fo:block>ok</fo:block><fo:block><fo:bogus/></fo:block>'));
    await generate(l);
    await expect(l.page.locator('.pdf-placeholder', { hasText: 'PDF Generation Failed' })).toBeVisible({ timeout: 60_000 });

    const problem = problems(l).getByRole('button', { name: /generated FO:\d+/ });
    await expect(problem).toContainText('fo:bogus');
    await problem.click();
    await expect(l.page.locator('.inner-tab.active .tab-name')).toHaveText('Generated FO');

    const lineNumber = await l.page.evaluate(() => (window as any).monaco.editor.getEditors()[0].getPosition().lineNumber);
    const lineText = await l.page.evaluate(n => (window as any).monaco.editor.getEditors()[0].getModel().getLineContent(n), lineNumber);
    expect(lineText).toContain('<fo:bogus');
    await expect.poll(() => markers(l)).toContainEqual({ line: lineNumber, severity: 8 });
    expect(await l.page.evaluate(() => (window as any).monaco.editor.getEditors()[0].getOption((window as any).monaco.editor.EditorOption.readOnly))).toBe(true);

    // The FO that FOP failed on can still be saved
    await expect(l.page.getByRole('button', { name: 'Save FO As...' })).toBeEnabled();
    await l.close();
  });

  test('shows FOP warnings while still showing the PDF', async () => {
    const { l, ws } = await setUp();
    fs.writeFileSync(path.join(ws, 'xsl', 'doc.xsl'), WARNING);
    await generate(l);
    await expect(l.page.locator('iframe[title="PDF Preview - ws"]')).toBeVisible({ timeout: 60_000 });
    // A successful generation doesn't pop the panel open; the toggle shows the count
    await l.page.getByRole('button', { name: 'Show Output / Errors (1 warning)' }).click();
    await expect(problems(l).getByRole('listitem')).toHaveCount(1);
    await expect(problems(l)).toContainText('NoSuchFont');
    await l.close();
  });
});
