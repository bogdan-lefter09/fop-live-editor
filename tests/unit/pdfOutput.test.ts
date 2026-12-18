import { afterEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import * as pdfOutput from '../../src/main/pdfOutput';
import { cleanupTempDirs, makeTempDir } from '../helpers/tmp';

afterEach(cleanupTempDirs);

const touch = (file: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '%PDF');
};

describe('workspaceOutputDir', () => {
  it("gives each workspace its own folder under this instance's folder", () => {
    const userData = makeTempDir();
    const a = pdfOutput.workspaceOutputDir(userData, path.join(userData, 'ws-a'));
    const b = pdfOutput.workspaceOutputDir(userData, path.join(userData, 'ws-b'));
    expect(a).not.toBe(b);
    // userData/pdf-output/<this process's pid>/<workspace hash>
    expect(path.dirname(a)).toBe(path.join(userData, pdfOutput.OUTPUT_FOLDER, String(process.pid)));
    expect(path.dirname(b)).toBe(path.join(userData, pdfOutput.OUTPUT_FOLDER, String(process.pid)));
  });

  it('ignores case and a trailing separator, like Windows paths', () => {
    const userData = makeTempDir();
    const ws = path.join(userData, 'My Workspace');
    expect(pdfOutput.workspaceOutputDir(userData, ws.toUpperCase())).toBe(pdfOutput.workspaceOutputDir(userData, ws));
    expect(pdfOutput.workspaceOutputDir(userData, ws + path.sep)).toBe(pdfOutput.workspaceOutputDir(userData, ws));
  });
});

describe('newOutputPath', () => {
  it('creates the folder and returns a new, increasing file name each time', () => {
    const dir = path.join(makeTempDir(), 'out');
    const first = pdfOutput.newOutputPath(dir);
    const second = pdfOutput.newOutputPath(dir);
    expect(fs.existsSync(dir)).toBe(true);
    expect(path.dirname(first)).toBe(dir);
    expect(first).not.toBe(second);
    const seq = (p: string) => Number(/preview-(\d+)\.pdf$/.exec(p)![1]);
    expect(seq(second)).toBeGreaterThan(seq(first));
  });
});

describe('foPathFor', () => {
  it('puts the FO next to the PDF, with the same name', () => {
    expect(pdfOutput.foPathFor('C:\\out\\preview-12.pdf')).toBe('C:\\out\\preview-12.fo');
  });
});

describe('removeOlderOutputs', () => {
  it('deletes older previews in the same folder and keeps the current and newer ones', () => {
    const dir = path.join(makeTempDir(), 'out');
    const [oldest, older, current, newer] = [1, 2, 3, 4].map(() => pdfOutput.newOutputPath(dir));
    [oldest, older, current, newer].forEach(touch);
    const unrelated = path.join(dir, 'notes.txt');
    touch(unrelated);

    pdfOutput.removeOlderOutputs(current);

    expect(fs.existsSync(oldest)).toBe(false);
    expect(fs.existsSync(older)).toBe(false);
    expect(fs.existsSync(current)).toBe(true);
    expect(fs.existsSync(newer)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
  });

  it('deletes the FO files of older previews too', () => {
    const dir = path.join(makeTempDir(), 'out');
    const [older, current] = [1, 2].map(() => pdfOutput.newOutputPath(dir));
    const files = [older, current].flatMap(pdf => [pdf, pdfOutput.foPathFor(pdf)]);
    files.forEach(touch);

    pdfOutput.removeOlderOutputs(current);

    expect(fs.existsSync(older)).toBe(false);
    expect(fs.existsSync(pdfOutput.foPathFor(older))).toBe(false);
    expect(fs.existsSync(current)).toBe(true);
    expect(fs.existsSync(pdfOutput.foPathFor(current))).toBe(true);
  });

  it('leaves other workspaces\' previews alone', () => {
    const userData = makeTempDir();
    const dirA = pdfOutput.workspaceOutputDir(userData, path.join(userData, 'a'));
    const dirB = pdfOutput.workspaceOutputDir(userData, path.join(userData, 'b'));
    const b = pdfOutput.newOutputPath(dirB);
    touch(b);
    const a = pdfOutput.newOutputPath(dirA);
    touch(a);

    pdfOutput.removeOlderOutputs(a);

    expect(fs.existsSync(a)).toBe(true);
    expect(fs.existsSync(b)).toBe(true);
  });

  it('does nothing for a file name it did not create', () => {
    const dir = makeTempDir();
    const other = path.join(dir, 'preview-1.pdf');
    touch(other);
    pdfOutput.removeOlderOutputs(path.join(dir, 'output.pdf'));
    expect(fs.existsSync(other)).toBe(true);
  });
});

describe('isProcessRunning', () => {
  it('is true for this process and false for a pid that is not running', () => {
    expect(pdfOutput.isProcessRunning(process.pid)).toBe(true);
    expect(pdfOutput.isProcessRunning(deadPid())).toBe(false);
  });
});

describe('clearStaleOutputs', () => {
  const pidDir = (userData: string, pid: number) => path.join(userData, pdfOutput.OUTPUT_FOLDER, String(pid));

  it('keeps the folders of running instances and removes those of exited ones', () => {
    const userData = makeTempDir();
    const ws = path.join(userData, 'ws');
    const own = pdfOutput.newOutputPath(pdfOutput.workspaceOutputDir(userData, ws));
    const dead = deadPid();
    const stale = pdfOutput.newOutputPath(pdfOutput.workspaceOutputDir(userData, ws, dead));
    [own, stale].forEach(touch);

    pdfOutput.clearStaleOutputs(userData);

    expect(fs.existsSync(own)).toBe(true);
    expect(fs.existsSync(pidDir(userData, dead))).toBe(false);
  });

  it("keeps another running instance's folder", () => {
    const userData = makeTempDir();
    const other = pdfOutput.newOutputPath(pdfOutput.workspaceOutputDir(userData, path.join(userData, 'ws'), 4242));
    touch(other);
    pdfOutput.clearStaleOutputs(userData, pid => pid === 4242);
    expect(fs.existsSync(other)).toBe(true);
  });

  it("never removes this process's folder, whatever the running check says", () => {
    const userData = makeTempDir();
    const own = pdfOutput.newOutputPath(pdfOutput.workspaceOutputDir(userData, path.join(userData, 'ws')));
    touch(own);
    pdfOutput.clearStaleOutputs(userData, () => false);
    expect(fs.existsSync(own)).toBe(true);
  });

  it('removes the old single output.pdf and folders from an earlier layout, but nothing else', () => {
    const userData = makeTempDir();
    const oldLayout = path.join(userData, pdfOutput.OUTPUT_FOLDER, '0123456789abcdef', 'preview-1.pdf');
    touch(oldLayout);
    touch(path.join(userData, 'output.pdf'));
    touch(path.join(userData, 'config.json'));

    pdfOutput.clearStaleOutputs(userData);

    expect(fs.existsSync(path.dirname(oldLayout))).toBe(false);
    expect(fs.existsSync(path.join(userData, 'output.pdf'))).toBe(false);
    expect(fs.existsSync(path.join(userData, 'config.json'))).toBe(true);
  });

  it('is fine when there is nothing to remove', () => {
    expect(() => pdfOutput.clearStaleOutputs(makeTempDir())).not.toThrow();
  });
});

// A pid that no running process has: start a process and wait for it to exit
function deadPid(): number {
  const { pid } = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf-8' });
  return pid!;
}
