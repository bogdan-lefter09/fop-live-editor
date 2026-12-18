import fs from 'fs';
import path from 'path';
import { OUTPUT_FOLDER } from './pdfOutput';

// Getting a generated preview out of the app: Save PDF As, Save FO As, and Open in default PDF viewer.

/** Folder, inside this instance's preview folder, for copies handed to the system PDF viewer. */
const VIEWER_FOLDER = 'open';
/** Folder, inside this instance's preview folder, for snapshots taken while the Save PDF As dialog is open. */
const SAVE_FOLDER = 'save';

const normalize = (p: string) => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();

/**
 * File name offered in the save dialog: the XML file's name with the given extension (.pdf by default).
 * Accepts workspace-relative (`xml/sub/invoice.xml`) or absolute paths.
 */
export function suggestedPdfName(xmlPath: string, extension = '.pdf'): string {
  const base = xmlPath.split(/[\\/]/).pop() || '';
  const stem = base.replace(/\.[^.]*$/, '');
  return `${stem || 'output'}${extension}`;
}

/**
 * Whether filePath is a preview PDF this app instance generated. The renderer passes the path, so the
 * main process only copies files from its own preview folder, never arbitrary files.
 */
export function isPreviewPdf(userDataPath: string, filePath: string, pid: number = process.pid, extension = '.pdf'): boolean {
  if (!filePath || path.extname(filePath).toLowerCase() !== extension) return false;
  const root = normalize(path.join(userDataPath, OUTPUT_FOLDER, String(pid)));
  const target = normalize(filePath);
  return target.startsWith(root + path.sep) && fs.existsSync(filePath);
}

/** Whether filePath is a generated FO file in this app instance's preview folder (see isPreviewPdf) */
export function isPreviewFo(userDataPath: string, filePath: string, pid: number = process.pid): boolean {
  return isPreviewPdf(userDataPath, filePath, pid, '.fo');
}

/** Copies a preview PDF (or FO file) to dest. Throws a readable error if dest can't be written (e.g. open in another viewer). */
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
  return copyIntoOwnFolder(path.join(userDataPath, OUTPUT_FOLDER, String(pid), VIEWER_FOLDER), source, fileName);
}

/**
 * Copies a preview PDF aside before the Save PDF As dialog opens. While the dialog is open, a
 * regeneration (auto-generate after an outside change) may delete the preview, so the save copies
 * from this snapshot instead: the user gets exactly the PDF they were looking at.
 * Remove it with discardSnapshot once the save is done or cancelled.
 */
export function snapshotForSave(userDataPath: string, source: string, pid: number = process.pid): string {
  return copyIntoOwnFolder(path.join(userDataPath, OUTPUT_FOLDER, String(pid), SAVE_FOLDER), source, path.basename(source));
}

/** Removes a snapshot taken by snapshotForSave, with its folder. Never throws. */
export function discardSnapshot(snapshotPath: string): void {
  try {
    fs.rmSync(path.dirname(snapshotPath), { recursive: true, force: true });
  } catch {
    // Left over; clearStaleOutputs removes it once this instance has exited
  }
}

function copyIntoOwnFolder(root: string, source: string, fileName: string): string {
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
