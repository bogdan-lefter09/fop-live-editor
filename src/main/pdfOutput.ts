import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// Where generated preview PDFs go: userData/pdf-output/<pid>/<workspace hash>/preview-<n>.pdf, with the
// FO the stylesheet generated for it next to it as preview-<n>.fo.
// Each running app instance has its own folder, and in it each workspace has its own folder. Each
// generation writes a new file, so one workspace never overwrites the PDF another is showing, a file
// that is still open in the viewer is never written to, and starting a second instance doesn't
// delete the previews the first one is showing.

export const OUTPUT_FOLDER = 'pdf-output';
const FILE_PATTERN = /^preview-(\d+)\.(?:pdf|fo)$/;

/**
 * Folder for a workspace's preview PDFs in this app instance (pid). Windows paths are
 * case-insensitive, so the key is too.
 */
export function workspaceOutputDir(userDataPath: string, workspacePath: string, pid: number = process.pid): string {
  const key = path.resolve(workspacePath).replace(/[\\/]+$/, '').toLowerCase();
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  return path.join(userDataPath, OUTPUT_FOLDER, String(pid), hash);
}

/** Whether a process with this id is running. Signal 0 only checks; EPERM means it exists but isn't ours. */
export function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// Increasing sequence for file names. Starts from the clock so names also keep increasing across restarts.
let lastSequence = 0;
function nextSequence(): number {
  lastSequence = Math.max(lastSequence + 1, Date.now());
  return lastSequence;
}

/** Path for the next preview PDF in dir. Creates dir if needed. */
export function newOutputPath(dir: string): string {
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `preview-${nextSequence()}.pdf`);
}

/** The FO file that goes with a preview PDF: preview-<n>.fo next to preview-<n>.pdf */
export function foPathFor(pdfPath: string): string {
  return pdfPath.replace(/\.pdf$/i, '') + '.fo';
}

/**
 * Deletes the previews (PDFs and their FO files) in keep's folder that are older than keep. Newer ones are left alone: they
 * belong to a generation that finished after this one. Files that can't be deleted (still open) are
 * skipped and picked up next time.
 */
export function removeOlderOutputs(keep: string): void {
  const dir = path.dirname(keep);
  const keepMatch = FILE_PATTERN.exec(path.basename(keep));
  if (!keepMatch) return;
  const keepSequence = Number(keepMatch[1]);

  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names) {
    const match = FILE_PATTERN.exec(name);
    if (match && Number(match[1]) < keepSequence) {
      try {
        fs.rmSync(path.join(dir, name), { force: true });
      } catch {
        // Still open somewhere; try again after the next generation
      }
    }
  }
}

/**
 * Removes previews left by app instances that are no longer running, plus the single output.pdf that
 * older versions used. Folders of this process and of other instances that are still running are
 * kept. If a pid was reused by another program, its folder stays until a later start; that's harmless.
 */
export function clearStaleOutputs(userDataPath: string, isRunning: (pid: number) => boolean = isProcessRunning): void {
  const root = path.join(userDataPath, OUTPUT_FOLDER);
  const stale: string[] = [path.join(userDataPath, 'output.pdf')];
  let names: string[] = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    // No previews yet
  }
  for (const name of names) {
    // Anything that isn't a pid folder is left over from an earlier layout
    const pid = /^\d+$/.test(name) ? Number(name) : NaN;
    if (pid === process.pid || (pid && isRunning(pid))) continue;
    stale.push(path.join(root, name));
  }
  for (const target of stale) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      // Not critical: leftovers are cleaned up on a later start
    }
  }
}
