import { expect, test } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { createWorkspaceViaUi, explorerItem, launchApp, removeTempDirs, tmpDir } from '../helpers/electronApp';

// The editor (Monaco) is bundled with the app, so it must work without network access.

test.afterAll(removeTempDirs);

test('the editor loads and works with all network requests blocked', async () => {
  const l = await launchApp();
  const networkRequests: string[] = [];
  await l.page.context().route(/^https?:\/\//, route => {
    networkRequests.push(route.request().url());
    return route.abort();
  });

  const parent = tmpDir('fop-e2e-parent-');
  await createWorkspaceViaUi(l, parent, 'ws');
  const ws = path.join(parent, 'ws');
  fs.writeFileSync(path.join(ws, 'xml', 'offline.xml'), '<root>\n  <item>offline text</item>\n</root>\n');
  await l.page.locator('.file-tree-item.folder', { hasText: 'xml' }).first().click({ button: 'right' });
  await l.page.locator('.context-menu-item', { hasText: 'Refresh' }).click();

  await explorerItem(l.page, 'offline.xml').click();
  await expect(l.page.locator('.monaco-editor .view-lines')).toContainText('offline text', { timeout: 30_000 });

  // XML highlighting: the bundled XML grammar colours tags differently from text
  await expect.poll(() => l.page.locator('.monaco-editor .view-line').nth(1).locator('span[class*="mtk"]').evaluateAll(
    spans => new Set(spans.map(s => s.className)).size
  )).toBeGreaterThan(1);

  // Typing works and reaches the app (the tab shows the file as edited)
  await l.page.locator('.monaco-editor .view-line').nth(1).click();
  await l.page.keyboard.press('End');
  await l.page.keyboard.type(' typed');
  // Read the model, not the rendered lines: in a narrow window (as in CI) the line wraps, and the
  // DOM doesn't keep the wrapped part next to the rest of the line
  await expect.poll(() => l.page.evaluate(() => (window as any).monaco.editor.getEditors()[0].getValue()))
    .toContain('offline text</item> typed');
  await expect(l.page.locator('.inner-tab', { hasText: 'offline.xml' }).locator('.dirty-indicator')).toBeVisible();

  // The find widget is part of the bundled editor features
  await l.page.keyboard.press('Control+f');
  await expect(l.page.locator('.monaco-editor .find-widget')).toBeVisible();

  // Tests get the bundled Monaco through window.monaco (only set under E2E)
  expect(await l.page.evaluate(() => (window as any).monaco?.editor.getEditors().length)).toBe(1);

  expect(networkRequests).toEqual([]);
  await l.close();
});
