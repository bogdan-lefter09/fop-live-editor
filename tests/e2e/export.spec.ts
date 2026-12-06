import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createWorkspaceViaUi, hasFop, launchApp, Launched, removeTempDirs, tmpDir } from '../helpers/electronApp';

test.afterAll(removeTempDirs);

test.describe('getting the PDF out (needs real FOP)', () => {
  test.skip(!hasFop, 'Set FOP_DIR, GSON_JAR and FOP_JAVA_HOME/JAVA_HOME to run');

  // Next save dialogs return `file` (or cancel when null); the options they were opened with are recorded
  const stubSaveDialog = (l: Launched, file: string | null) =>
    l.app.evaluate(({ dialog }, f) => {
      const g = globalThis as any;
      g.saveDialogCalls = g.saveDialogCalls ?? [];
      dialog.showSaveDialog = (async (...args: any[]) => {
        g.saveDialogCalls.push(args[args.length - 1]);
        return { canceled: f === null, filePath: f ?? '' };
      }) as any;
    }, file);

  const saveDialogCalls = (l: Launched) =>
    l.app.evaluate(() => ((globalThis as any).saveDialogCalls ?? []) as { defaultPath: string }[]);

  async function generate(l: Launched) {
    await l.page.locator('select:visible').nth(0).selectOption({ label: 'invoice.xml' });
    await l.page.locator('select:visible').nth(1).selectOption({ label: 'invoice.xsl' });
    await l.page.getByRole('button', { name: 'Generate PDF' }).click();
    await expect(l.page.locator('[aria-label="PDF Preview - ws"]')).toBeVisible({ timeout: 60_000 });
  }

  const isPdf = (file: string) => fs.readFileSync(file).subarray(0, 4).toString() === '%PDF';

  test('Save PDF As writes the PDF and remembers the folder per workspace', async () => {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    await createWorkspaceViaUi(l, parent, 'ws');
    const ws = path.join(parent, 'ws');

    const saveButton = l.page.getByRole('button', { name: 'Save PDF As...' });
    await expect(saveButton).toBeDisabled();
    await generate(l);
    await expect(saveButton).toBeEnabled();

    // First save: the dialog opens in the workspace folder, named after the XML file
    const outDir = tmpDir('fop-e2e-export-');
    const first = path.join(outDir, 'first.pdf');
    await stubSaveDialog(l, first);
    await saveButton.click();
    await expect(l.page.getByText(`Saved PDF to ${first}`)).toBeVisible();
    expect(isPdf(first)).toBe(true);
    expect((await saveDialogCalls(l))[0].defaultPath).toBe(path.join(ws, 'invoice.pdf'));

    // Second save, from the menu shortcut: the dialog opens in the folder used last time
    await stubSaveDialog(l, null);
    await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu-save-pdf'));
    await expect.poll(async () => (await saveDialogCalls(l)).length).toBe(2);
    expect((await saveDialogCalls(l))[1].defaultPath).toBe(path.join(outDir, 'invoice.pdf'));
    await l.close();
  });

  test('Save FO As writes the FO the stylesheet generated, from the toolbar and the menu', async () => {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    await createWorkspaceViaUi(l, parent, 'ws');
    const ws = path.join(parent, 'ws');

    const saveButton = l.page.getByRole('button', { name: 'Save FO As...' });
    await expect(saveButton).toBeDisabled();
    await generate(l);
    await expect(saveButton).toBeEnabled();

    const outDir = tmpDir('fop-e2e-export-');
    const saved = path.join(outDir, 'invoice.fo');
    await stubSaveDialog(l, saved);
    await saveButton.click();
    await expect(l.page.getByText(`Saved FO to ${saved}`)).toBeVisible();
    const fo = fs.readFileSync(saved, 'utf8');
    expect(fo.startsWith('<?xml')).toBe(true);
    expect(fo).toContain('<fo:root');
    expect((await saveDialogCalls(l))[0].defaultPath).toBe(path.join(ws, 'invoice.fo'));

    // From the File menu; the folder used last time is remembered (shared with Save PDF As)
    await stubSaveDialog(l, null);
    await l.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu-save-fo'));
    await expect.poll(async () => (await saveDialogCalls(l)).length).toBe(2);
    expect((await saveDialogCalls(l))[1].defaultPath).toBe(path.join(outDir, 'invoice.fo'));
    await l.close();
  });

  test('Open in Viewer opens a copy of the PDF, not the preview file', async () => {
    const parent = tmpDir('fop-e2e-parent-');
    const l = await launchApp({ withFop: true });
    await createWorkspaceViaUi(l, parent, 'ws');
    await generate(l);

    await l.app.evaluate(({ shell }) => {
      const g = globalThis as any;
      g.openedPaths = [];
      shell.openPath = (async (p: string) => { g.openedPaths.push(p); return ''; }) as any;
    });
    await l.page.getByRole('button', { name: 'Open in Viewer' }).click();
    await expect.poll(() => l.app.evaluate(() => (globalThis as any).openedPaths.length)).toBe(1);

    const opened: string = await l.app.evaluate(() => (globalThis as any).openedPaths[0]);
    const src = await l.page.locator('[aria-label="PDF Preview - ws"]').getAttribute('data-src');
    const preview = decodeURI(src!.replace('file:///', '').split('?')[0]);
    expect(path.basename(opened)).toBe('invoice.pdf');
    expect(path.resolve(opened)).not.toBe(path.resolve(preview));
    expect(isPdf(opened)).toBe(true);

    // Regenerating replaces the preview but leaves the copy the viewer has open
    await l.page.getByRole('button', { name: 'Generate PDF' }).click();
    await expect.poll(async () => {
      const s = await l.page.locator('[aria-label="PDF Preview - ws"]').getAttribute('data-src');
      return decodeURI(s!.replace('file:///', '').split('?')[0]);
    }, { timeout: 60_000 }).not.toBe(preview);
    expect(fs.existsSync(opened)).toBe(true);
    await l.close();
  });
});
