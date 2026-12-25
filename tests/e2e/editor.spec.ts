import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createWorkspaceViaUi, explorerItem, launchApp, Launched, removeTempDirs, tmpDir } from '../helpers/electronApp';

// Editor behaviour across tab switches: each open file keeps its own text, undo history and cursor.

test.afterAll(removeTempDirs);

async function openWorkspace() {
  const parent = tmpDir('fop-e2e-parent-');
  const l = await launchApp();
  await createWorkspaceViaUi(l, parent, 'ws');
  const ws = path.join(parent, 'ws');
  fs.writeFileSync(path.join(ws, 'xml', 'a.xml'), '<a>\n  first file\n</a>\n');
  fs.writeFileSync(path.join(ws, 'xml', 'b.xml'), '<b>\n  second file\n</b>\n');
  await refreshExplorer(l);
  await expect(explorerItem(l.page, 'a.xml')).toBeVisible();
  await expect(explorerItem(l.page, 'b.xml')).toBeVisible();
  return { l, ws };
}

// Files written right after the workspace is created can land before the explorer's watcher is
// running, so refresh explicitly instead of waiting for it
async function refreshExplorer(l: Launched) {
  await l.page.locator('.file-tree-item.folder', { hasText: 'xml' }).first().click({ button: 'right' });
  await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();
}

const tab = (l: Launched, name: string) => l.page.locator('.inner-tab', { hasText: name });

// The visible Monaco editor. Bundled Monaco is set on window.monaco under E2E (see monacoSetup.ts);
// Monaco loaded from the CDN comes from the AMD loader's module cache instead.
const editorState = (l: Launched) =>
  l.page.evaluate(async () => {
    let monaco: any = (window as any).monaco;
    if (!monaco) {
      const loaded: any = await new Promise(resolve => (window as any).require(['vs/editor/editor.main'], resolve));
      monaco = loaded.m || loaded;
    }
    const editors = monaco.editor.getEditors();
    const editor = editors.find((e: any) => e.getContainerDomNode().offsetParent !== null);
    const selection = editor.getSelection();
    return {
      editorCount: editors.length,
      value: editor.getValue() as string,
      position: editor.getPosition() as { lineNumber: number; column: number },
      selectedText: editor.getModel().getValueInRange(selection) as string,
    };
  });

async function openFile(l: Launched, name: string) {
  await explorerItem(l.page, name).click();
  await expect(tab(l, name)).toBeVisible();
  // Monaco loads asynchronously the first time; its loader is only there once the editor is shown
  await expect(l.page.locator('.monaco-editor .view-lines')).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await editorState(l)).value).toContain(name === 'a.xml' ? 'first file' : 'second file');
}

// A real click: Monaco ignores keys after a programmatic focus() on its hidden textarea
const clickIntoEditor = (l: Launched) => l.page.locator('.monaco-editor .view-line').first().click();

// Puts the cursor at the end of line 2 and types text
async function typeOnLine2(l: Launched, text: string) {
  await l.page.locator('.monaco-editor .view-line').nth(1).click();
  await l.page.keyboard.press('End');
  await l.page.keyboard.type(text);
}

test('keeps undo history and cursor position when switching tabs', async () => {
  const { l } = await openWorkspace();
  await openFile(l, 'a.xml');
  await typeOnLine2(l, ' EDITED');
  const before = await editorState(l);
  expect(before.value).toContain('first file EDITED');

  await openFile(l, 'b.xml');
  await tab(l, 'a.xml').click();
  await expect.poll(async () => (await editorState(l)).value).toContain('first file EDITED');

  const after = await editorState(l);
  expect(after.position).toEqual(before.position);
  // One editor for all files, not one per tab or per workspace
  expect(after.editorCount).toBe(1);

  await clickIntoEditor(l);
  await l.page.keyboard.press('Control+z');
  await expect.poll(async () => (await editorState(l)).value).not.toContain('EDITED');
  expect((await editorState(l)).value).toContain('first file');
  await l.close();
});

test('keeps undo history when an open file is renamed', async () => {
  const { l, ws } = await openWorkspace();
  await openFile(l, 'a.xml');
  await typeOnLine2(l, ' EDITED');
  await l.page.keyboard.press('Control+s');
  await expect(tab(l, 'a.xml').locator('.dirty-indicator')).toHaveCount(0);

  await explorerItem(l.page, 'a.xml').click({ button: 'right' });
  await l.page.locator('.context-menu-item', { hasText: 'Rename' }).click();
  const input = l.page.locator('.file-name-input');
  await input.fill('renamed.xml');
  await input.press('Enter');
  await expect(tab(l, 'renamed.xml')).toBeVisible();
  expect(fs.existsSync(path.join(ws, 'xml', 'renamed.xml'))).toBe(true);

  await tab(l, 'renamed.xml').click();
  await clickIntoEditor(l);
  await l.page.keyboard.press('Control+z');
  await expect.poll(async () => (await editorState(l)).value).not.toContain('EDITED');
  await l.close();
});

test('shows a file\'s current content again after its tab was closed', async () => {
  const { l } = await openWorkspace();
  await openFile(l, 'a.xml');
  await typeOnLine2(l, ' UNSAVED');
  await openFile(l, 'b.xml');
  // Closing a dirty tab asks whether to save
  await tab(l, 'a.xml').locator('.tab-close').click();
  await l.page.getByRole('dialog', { name: 'Unsaved changes' }).getByRole('button', { name: "Don't Save" }).click();
  await expect(tab(l, 'a.xml')).toHaveCount(0);

  await openFile(l, 'a.xml');
  expect((await editorState(l)).value).not.toContain('UNSAVED');
  await l.close();
});

test('highlights a search match in a file opened in another tab', async () => {
  const { l, ws } = await openWorkspace();
  fs.writeFileSync(path.join(ws, 'xml', 'needle.xml'), '<root>\n  line two\n  the unique-needle-token here\n</root>\n');
  await refreshExplorer(l);
  await openFile(l, 'a.xml');
  await openFile(l, 'b.xml');

  await l.page.getByTitle('Search').click();
  await l.page.getByPlaceholder('Search...').fill('unique-needle-token');
  await l.page.locator('.search-file-name', { hasText: 'needle.xml' }).click();
  const match = l.page.locator('.search-match-item').first();
  if (!(await match.isVisible())) await l.page.locator('.search-file-name', { hasText: 'needle.xml' }).click();
  await match.click();

  await expect(tab(l, 'needle.xml')).toBeVisible();
  await expect.poll(async () => (await editorState(l)).selectedText).toBe('unique-needle-token');
  expect((await editorState(l)).position.lineNumber).toBe(3);

  // Back to an already open tab, then to the match again: highlighted in the existing tab too
  await tab(l, 'a.xml').click();
  await match.click();
  await expect.poll(async () => (await editorState(l)).selectedText).toBe('unique-needle-token');
  await l.close();
});

test('a file keeps its encoding, and a character it can\'t hold is not saved', async () => {
  const { l, ws } = await openWorkspace();
  const file = path.join(ws, 'xml', 'b.xml');
  const xml = (text: string) => `<?xml version="1.0" encoding="ISO-8859-1"?>\n<b>second file Müller${text}</b>\n`;
  fs.writeFileSync(file, xml(''), 'latin1');
  await openFile(l, 'b.xml');
  expect((await editorState(l)).value).toBe(xml(''));

  // Through Monaco, because Playwright can't press keys that a US keyboard doesn't have
  const type = async (text: string) => {
    await l.page.locator('.monaco-editor .view-line').nth(1).click();
    await l.page.evaluate(typed => {
      const editor = (window as any).monaco.editor.getEditors()[0];
      const end = editor.getModel().getLineMaxColumn(2);
      editor.setPosition({ lineNumber: 2, column: end - '</b>'.length });
      editor.trigger('keyboard', 'type', { text: typed });
    }, text);
    await l.page.keyboard.press('Control+s');
  };
  await type('é');
  await expect.poll(() => fs.readFileSync(file, 'latin1')).toBe(xml('é'));

  await type('€');
  await expect(l.page.getByText('"€" on line 2 can\'t be saved in ISO-8859-1')).toBeVisible();
  await expect(tab(l, 'b.xml').locator('.dirty-indicator')).toBeVisible();
  expect(fs.readFileSync(file, 'latin1')).toBe(xml('é'));
  await l.close();
});
