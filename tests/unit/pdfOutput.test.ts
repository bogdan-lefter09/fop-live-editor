import { afterEach, describe, expect, it } from 'vitest';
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
  it('gives each workspace its own folder under userData', () => {
    const userData = makeTempDir();
    const a = pdfOutput.workspaceOutputDir(userData, path.join(userData, 'ws-a'));
    const b = pdfOutput.workspaceOutputDir(userData, path.join(userData, 'ws-b'));
    expect(a).not.toBe(b);
    expect(path.dirname(a)).toBe(path.join(userData, pdfOutput.OUTPUT_FOLDER));
    expect(path.dirname(b)).toBe(path.join(userData, pdfOutput.OUTPUT_FOLDER));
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

describe('clearAllOutputs', () => {
  it('removes all previews and the old single output.pdf, but nothing else', () => {
    const userData = makeTempDir();
    const preview = pdfOutput.newOutputPath(pdfOutput.workspaceOutputDir(userData, path.join(userData, 'ws')));
    touch(preview);
    touch(path.join(userData, 'output.pdf'));
    touch(path.join(userData, 'config.json'));

    pdfOutput.clearAllOutputs(userData);

    expect(fs.existsSync(path.join(userData, pdfOutput.OUTPUT_FOLDER))).toBe(false);
    expect(fs.existsSync(path.join(userData, 'output.pdf'))).toBe(false);
    expect(fs.existsSync(path.join(userData, 'config.json'))).toBe(true);
  });

  it('is fine when there is nothing to remove', () => {
    expect(() => pdfOutput.clearAllOutputs(makeTempDir())).not.toThrow();
  });
});
