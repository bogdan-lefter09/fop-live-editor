import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

// Where generated preview PDFs go. Each workspace gets its own folder, and each generation writes a
// new file in it, so one workspace never overwrites the PDF another is showing, and a file that is
// still open in the viewer is never written to.

export const OUTPUT_FOLDER = 'pdf-output';
const FILE_PATTERN = /^preview-(\d+)\.pdf$/;

/** Folder for a workspace's preview PDFs. Windows paths are case-insensitive, so the key is too. */
export function workspaceOutputDir(userDataPath: string, workspacePath: string): string {
  const key = path.resolve(workspacePath).replace(/[\\/]+$/, '').toLowerCase();
  const hash = crypto.createHash('sha1').update(key).digest('hex').slice(0, 16);
  return path.join(userDataPath, OUTPUT_FOLDER, hash);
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

/**
 * Deletes the previews in keep's folder that are older than keep. Newer ones are left alone: they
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

/** Removes all previews from earlier runs, plus the single output.pdf that older versions used. */
export function clearAllOutputs(userDataPath: string): void {
  for (const target of [path.join(userDataPath, OUTPUT_FOLDER), path.join(userDataPath, 'output.pdf')]) {
    try {
      fs.rmSync(target, { recursive: true, force: true });
    } catch {
      // Not critical: leftovers are cleaned up on a later start
    }
  }
}
