import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createWorkspaceViaUi, explorerItem, launchApp, Launched, removeTempDirs, tmpDir } from '../helpers/electronApp';

// XML editing in the editor: well-formedness markers while typing, auto-closing and linked renaming
// of tags, and Format Document. None of it needs FOP.

test.afterAll(removeTempDirs);

const editor = (l: Launched) => l.page.locator('.monaco-editor').first();
const value = (l: Launched) => l.page.evaluate(() => (window as any).monaco.editor.getEditors()[0].getValue() as string);
const wellFormedMarkers = (l: Launched) =>
  l.page.evaluate(() => (window as any).monaco.editor.getModelMarkers({ owner: 'xml-well-formed' })
    .map((m: any) => ({ line: m.startLineNumber, message: m.message })));
// Puts the cursor at a 1-based line and column
const moveTo = (l: Launched, lineNumber: number, column: number) => l.page.evaluate(([lineNumber, column]) => {
  const ed = (window as any).monaco.editor.getEditors()[0];
  ed.setPosition({ lineNumber, column });
  ed.focus();
}, [lineNumber, column]);

async function openFile(content: string, file = 'a.xml') {
  const l = await launchApp({});
  const parent = tmpDir('fop-e2e-parent-');
  await createWorkspaceViaUi(l, parent, 'ws');
  const ws = path.join(parent, 'ws');
  const folder = file.endsWith('.xsl') ? 'xsl' : 'xml';
  fs.writeFileSync(path.join(ws, folder, file), content);
  await l.page.locator('.file-tree-item.folder', { hasText: folder }).first().click({ button: 'right' });
  await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();
  await explorerItem(l.page, file).click();
  await expect(editor(l).locator('.view-lines')).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => value(l)).toBe(content);
  return l;
}

test('marks a missing end tag while typing, and clears the marker once it is fixed', async () => {
  const l = await openFile('<doc>\n  <item>one</item>\n</doc>\n');
  expect(await wellFormedMarkers(l)).toEqual([]);

  // Delete "</item>" from line 2
  await moveTo(l, 2, 12);
  await l.page.keyboard.press('Shift+End');
  await l.page.keyboard.press('Delete');
  await expect.poll(() => wellFormedMarkers(l)).toEqual([
    { line: 3, message: 'Expected </item> to close <item> from line 2, found </doc>' },
  ]);
  await expect(editor(l).locator('.squiggly-error')).toHaveCount(1);

  await l.page.keyboard.type('</item>');
  await expect.poll(() => wellFormedMarkers(l)).toEqual([]);
  await l.close();
});

test('typing a start tag inserts its end tag, and renaming either tag renames the other', async () => {
  const l = await openFile('<doc>\n  \n</doc>\n');
  await moveTo(l, 2, 3);
  await l.page.keyboard.type('<fo:block>');
  await expect.poll(() => value(l)).toBe('<doc>\n  <fo:block></fo:block>\n</doc>\n');
  // The cursor stays between the two tags
  await l.page.keyboard.type('Hi');
  await expect.poll(() => value(l)).toBe('<doc>\n  <fo:block>Hi</fo:block>\n</doc>\n');

  // An empty element gets no end tag
  await l.page.keyboard.type('<br/>');
  await expect.poll(() => value(l)).toBe('<doc>\n  <fo:block>Hi<br/></fo:block>\n</doc>\n');

  // Rename the start tag: put the cursor at the end of "fo:block" in it and change it
  await moveTo(l, 2, 12);
  // Monaco looks up the partner tag shortly after the cursor moves, then highlights both names
  await expect(editor(l).locator('.linked-editing-decoration')).toHaveCount(2);
  await l.page.keyboard.press('Backspace');
  await l.page.keyboard.press('Backspace');
  await l.page.keyboard.press('Backspace');
  await l.page.keyboard.press('Backspace');
  await l.page.keyboard.press('Backspace');
  await l.page.keyboard.type('inline');
  await expect.poll(() => value(l)).toBe('<doc>\n  <fo:inline>Hi<br/></fo:inline>\n</doc>\n');
  await l.close();
});

test('Format Document (Shift+Alt+F) re-indents a stylesheet', async () => {
  // Monaco guesses the indentation (2 spaces) from the file
  const xsl =
    '<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">\n' +
    '<xsl:template match="/"><out>\n' +
    '  <xsl:value-of select="doc"/></out>\n' +
    '</xsl:template>\n' +
    '</xsl:stylesheet>\n';
  const l = await openFile(xsl, 'a.xsl');
  await moveTo(l, 1, 1);
  await l.page.keyboard.press('Shift+Alt+F');
  await expect.poll(() => value(l)).toBe(
    '<xsl:stylesheet version="1.0" xmlns:xsl="http://www.w3.org/1999/XSL/Transform">\n' +
    '  <xsl:template match="/">\n' +
    '    <out>\n' +
    '      <xsl:value-of select="doc"/>\n' +
    '    </out>\n' +
    '  </xsl:template>\n' +
    '</xsl:stylesheet>\n');
  // One undo brings the original back
  await l.page.keyboard.press('Control+z');
  await expect.poll(() => value(l)).toBe(xsl);
  await l.close();
});
