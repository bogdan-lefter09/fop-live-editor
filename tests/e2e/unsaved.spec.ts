import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createWorkspaceViaUi, explorerItem, hasFop, launchApp, Launched, removeTempDirs, tmpDir } from '../helpers/electronApp';

// Unsaved edits are never dropped without asking: closing a tab, switching or closing a workspace,
// closing the window, a change on disk, and deleting the file.

test.afterAll(removeTempDirs);

const ORIGINAL = '<a>\n  first file\n</a>\n';

async function openWorkspace(l: Launched, name = 'ws') {
  const parent = tmpDir('fop-e2e-parent-');
  await createWorkspaceViaUi(l, parent, name);
  const ws = path.join(parent, name);
  fs.writeFileSync(path.join(ws, 'xml', 'a.xml'), ORIGINAL);
  // Files written right after creating the workspace can arrive before its watcher runs
  await l.page.locator('.file-tree-item.folder', { hasText: 'xml' }).first().click({ button: 'right' });
  await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();
  await expect(explorerItem(l.page, 'a.xml')).toBeVisible();
  return ws;
}

const tab = (l: Launched, name: string) => l.page.locator('.inner-tab', { hasText: name });
const dialog = (l: Launched, title: string) => l.page.getByRole('dialog', { name: title });

// Opens a.xml and adds text to line 2 without saving
async function editA(l: Launched, text = ' EDITED') {
  await explorerItem(l.page, 'a.xml').click();
  await expect(l.page.locator('.monaco-editor .view-lines')).toBeVisible({ timeout: 30_000 });
  await expect(l.page.locator('.monaco-editor .view-line').nth(1)).toContainText('first file');
  await l.page.locator('.monaco-editor .view-line').nth(1).click();
  await l.page.keyboard.press('End');
  await l.page.keyboard.type(text);
  await expect(tab(l, 'a.xml').locator('.dirty-indicator')).toBeVisible();
}

const readA = (ws: string) => fs.readFileSync(path.join(ws, 'xml', 'a.xml'), 'utf-8');

test('closing an edited tab asks to save: Cancel, Don\'t Save and Save', async () => {
  const l = await launchApp();
  const ws = await openWorkspace(l);

  await editA(l);
  await tab(l, 'a.xml').locator('.tab-close').click();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: 'Cancel' }).click();
  await expect(tab(l, 'a.xml')).toBeVisible();

  await tab(l, 'a.xml').locator('.tab-close').click();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: "Don't Save" }).click();
  await expect(tab(l, 'a.xml')).toHaveCount(0);
  expect(readA(ws)).toBe(ORIGINAL);

  await editA(l, ' SAVED');
  await tab(l, 'a.xml').locator('.tab-close').click();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(tab(l, 'a.xml')).toHaveCount(0);
  expect(readA(ws)).toContain('first file SAVED');
  await l.close();
});

test("Enter on a focused Don't Save discards the edits; Enter with nothing focused saves", async () => {
  const l = await launchApp();
  const ws = await openWorkspace(l);

  await editA(l);
  await tab(l, 'a.xml').locator('.tab-close').click();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: "Don't Save" }).focus();
  await l.page.keyboard.press('Enter');
  await expect(tab(l, 'a.xml')).toHaveCount(0);
  expect(readA(ws)).toBe(ORIGINAL);

  await editA(l, ' SAVED');
  await tab(l, 'a.xml').locator('.tab-close').click();
  await expect(dialog(l, 'Unsaved changes')).toBeVisible();
  await l.page.keyboard.press('Enter');
  await expect(tab(l, 'a.xml')).toHaveCount(0);
  expect(readA(ws)).toContain('first file SAVED');
  await l.close();
});

test('switching workspace with unsaved edits asks first', async () => {
  const l = await launchApp();
  const ws = await openWorkspace(l, 'first');
  await editA(l);

  // A second workspace: creating it means leaving the first one
  await l.page.getByTitle('New Workspace').click();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: 'Cancel' }).click();
  await expect(l.page.locator('.workspace-name:visible')).toHaveText('first');
  await expect(tab(l, 'a.xml').locator('.dirty-indicator')).toBeVisible();

  await l.page.getByTitle('New Workspace').click();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: 'Save', exact: true }).click();
  await expect(l.page.getByPlaceholder('Enter workspace name...')).toBeVisible();
  expect(readA(ws)).toContain('first file EDITED');
  await l.close();
});

test('closing the window with unsaved edits asks first; Cancel keeps it open, Save saves and closes', async () => {
  const l = await launchApp();
  const ws = await openWorkspace(l);
  await editA(l);

  const closeWindow = () => l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());

  await closeWindow();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(l, 'Unsaved changes')).toHaveCount(0);
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);

  // Asking again works after a Cancel
  const exited = new Promise(resolve => l.app.process().once('exit', resolve));
  await closeWindow();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: 'Save', exact: true }).click();
  await exited;
  expect(readA(ws)).toContain('first file EDITED');
});

test('closing the window without unsaved edits closes right away', async () => {
  const l = await launchApp();
  await openWorkspace(l);
  const exited = new Promise(resolve => l.app.process().once('exit', resolve));
  await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  await exited;
});

test('Ctrl+R does not reload the window, which would drop unsaved edits', async () => {
  const l = await launchApp();
  await openWorkspace(l);
  await editA(l);

  let reloaded = false;
  l.page.on('domcontentloaded', () => { reloaded = true; });
  // Playwright's key presses go to the page and never reach the menu, so check the menu itself too
  const reloadItems = await l.app.evaluate(({ BrowserWindow, Menu }) => {
    const win = BrowserWindow.getAllWindows()[0];
    const items = Menu.getApplicationMenu()!.items
      .flatMap(menu => menu.submenu?.items ?? [])
      .filter(item => ['reload', 'forcereload'].includes(String(item.role).toLowerCase()));
    items.forEach(item => item.click(undefined, win, win.webContents));
    return items.length;
  });
  await l.page.keyboard.press('Control+R');
  await l.page.waitForTimeout(1000);
  expect(reloaded).toBe(false);
  await expect(tab(l, 'a.xml').locator('.dirty-indicator')).toBeVisible();
  expect(reloadItems).toBe(0);
  await l.close();
});

test('a change on disk to an edited file asks before replacing the edits', async () => {
  const l = await launchApp();
  const ws = await openWorkspace(l);
  // New workspaces have auto-generate on, which runs the file watcher
  await editA(l);

  // a.xml is only just created: the watcher can still be starting, or report this write as part of
  // the file being added. So write again if nothing happens.
  await expect(async () => {
    fs.writeFileSync(path.join(ws, 'xml', 'a.xml'), '<a>\n  changed outside\n</a>\n');
    await expect(dialog(l, 'File changed on disk')).toBeVisible({ timeout: 5000 });
  }).toPass({ timeout: 30_000 });
  await dialog(l, 'File changed on disk').getByRole('button', { name: 'Keep My Changes' }).click();
  await expect(l.page.locator('.monaco-editor .view-line').nth(1)).toContainText('first file EDITED');
  await expect(tab(l, 'a.xml').locator('.dirty-indicator')).toBeVisible();

  fs.writeFileSync(path.join(ws, 'xml', 'a.xml'), '<a>\n  changed again\n</a>\n');
  await dialog(l, 'File changed on disk').getByRole('button', { name: 'Reload From Disk' }).click();
  await expect(l.page.locator('.monaco-editor .view-line').nth(1)).toContainText('changed again');
  await expect(tab(l, 'a.xml').locator('.dirty-indicator')).toHaveCount(0);
  await l.close();
});

test('deleting an edited file warns even when delete confirmations are turned off', async () => {
  const userData = tmpDir('fop-e2e-userdata-');
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify({ skipDeleteConfirm: true }));
  const l = await launchApp({ userData });
  await l.stubTrash();
  const ws = await openWorkspace(l);
  await editA(l);

  await explorerItem(l.page, 'a.xml').click({ button: 'right' });
  await l.page.locator('.context-menu-item', { hasText: /^Delete$/ }).click();
  const confirm = l.page.locator('.confirm-dialog');
  await expect(confirm).toContainText("Unsaved changes in 'a.xml' will be lost.");
  await expect(confirm.getByText("Don't ask me again")).toHaveCount(0);
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(fs.existsSync(path.join(ws, 'xml', 'a.xml'))).toBe(true);

  // Without unsaved changes the setting applies again: deleted without a question
  fs.writeFileSync(path.join(ws, 'xml', 'other.xml'), '<o/>');
  await l.page.locator('.file-tree-item.folder', { hasText: 'xml' }).first().click({ button: 'right' });
  await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();
  await explorerItem(l.page, 'other.xml').click({ button: 'right' });
  await l.page.locator('.context-menu-item', { hasText: /^Delete$/ }).click();
  await expect(explorerItem(l.page, 'other.xml')).toHaveCount(0);
  expect(fs.existsSync(path.join(ws, 'xml', 'other.xml'))).toBe(false);
  await l.close();
});

test('Cancel on unsaved edits when restarting after a FOP change keeps the app running and working', async () => {
  test.skip(!hasFop, 'Set FOP_DIR, GSON_JAR and FOP_JAVA_HOME/JAVA_HOME to run');
  const l = await launchApp({ withFop: true });
  const ws = await openWorkspace(l);
  await editA(l);

  // Switch from the custom FOP to the bundled one and accept "Restart now?" (native confirms are accepted)
  await l.page.getByTitle('Settings').click();
  await l.page.getByLabel('Use bundled FOP').check();
  await l.page.locator('.ok-button').click();
  await dialog(l, 'Unsaved changes').getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog(l, 'Unsaved changes')).toHaveCount(0);

  // Still the same app with the edits, and the FOP server still generates PDFs
  expect(await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  await expect(tab(l, 'a.xml').locator('.dirty-indicator')).toBeVisible();
  expect(readA(ws)).toBe(ORIGINAL);
  await l.page.locator('select:visible').nth(0).selectOption({ label: 'invoice.xml' });
  await l.page.locator('select:visible').nth(1).selectOption({ label: 'invoice.xsl' });
  await l.page.getByRole('button', { name: /generate/i }).first().click();
  await expect(l.page.locator('[aria-label^="PDF Preview"]')).toBeVisible({ timeout: 60_000 });
  await l.close();
});
