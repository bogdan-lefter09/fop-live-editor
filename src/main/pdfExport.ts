import fs from 'fs';
import path from 'path';
import { OUTPUT_FOLDER } from './pdfOutput';

// Getting a generated preview PDF out of the app: Save PDF As, and Open in default PDF viewer.

/** Folder, inside this instance's preview folder, for copies handed to the system PDF viewer. */
const VIEWER_FOLDER = 'open';

const normalize = (p: string) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();

/**
 * File name offered in the save dialog: the XML file's name with a .pdf extension.
 * Accepts workspace-relative (`xml/sub/invoice.xml`) or absolute paths.
 */
export function suggestedPdfName(xmlPath: string): string {
  const base = xmlPath.split(/[\\/]/).pop() || '';
  const stem = base.replace(/\.[^.]*$/, '');
  return `${stem || 'output'}.pdf`;
}

/**
 * Whether filePath is a preview PDF this app instance generated. The renderer passes the path, so the
 * main process only copies files from its own preview folder, never arbitrary files.
 */
export function isPreviewPdf(userDataPath: string, filePath: string, pid: number = process.pid): boolean {
  if (!filePath || path.extname(filePath).toLowerCase() !== '.pdf') return false;
  const root = normalize(path.join(userDataPath, OUTPUT_FOLDER, String(pid)));
  const target = normalize(filePath);
  return target.startsWith(root + path.sep) && fs.existsSync(filePath);
}

/** Copies a preview PDF to dest. Throws a readable error if dest can't be written (e.g. open in another viewer). */
export function exportPdf(source: string, dest: string): void {
  if (normalize(source) === normalize(dest)) return;
  try {
    fs.copyFileSync(source, dest);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') {
      throw new Error(`Can't write "${dest}". It may be open in another program, or the folder may be read-only.`);
    }
    throw err;
  }
}

/**
 * Copies a preview PDF for the system viewer and returns the copy's path. Each copy gets its own folder,
 * so it keeps a readable name, a later regeneration never changes a file the viewer has open, and a
 * copy that is still open never blocks the next one. The copies sit in this instance's preview folder,
 * so clearStaleOutputs removes them once the instance has exited.
 */
export function copyForViewer(userDataPath: string, source: string, fileName: string, pid: number = process.pid): string {
  const root = path.join(userDataPath, OUTPUT_FOLDER, String(pid), VIEWER_FOLDER);
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'v'));
  const dest = path.join(dir, path.basename(fileName));
  fs.copyFileSync(source, dest);
  return dest;
}

/** Key for remembering the last Save PDF As folder of a workspace. Windows paths are case-insensitive. */
export function workspaceKey(workspacePath: string): string {
  return normalize(workspacePath);
}

/**
 * Folder the save dialog opens in: the last folder used for this workspace if it still exists,
 * otherwise the workspace folder.
 */
export function defaultSaveFolder(lastFolders: Record<string, string>, workspacePath: string): string {
  const last = lastFolders[workspaceKey(workspacePath)];
  return last && fs.existsSync(last) ? last : workspacePath;
}
