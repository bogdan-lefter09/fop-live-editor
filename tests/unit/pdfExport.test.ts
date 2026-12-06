import { afterEach, describe, expect, it } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as pdfExport from '../../src/main/pdfExport';
import * as pdfOutput from '../../src/main/pdfOutput';
import { cleanupTempDirs, makeTempDir, write } from '../helpers/tmp';

afterEach(cleanupTempDirs);

// A preview PDF as the app generates it: userData/pdf-output/<pid>/<workspace hash>/preview-<n>.pdf
const makePreview = (userData: string, content = '%PDF-1.4 preview') => {
  const file = pdfOutput.newOutputPath(pdfOutput.workspaceOutputDir(userData, path.join(userData, 'ws')));
  fs.writeFileSync(file, content);
  return file;
};

describe('suggestedPdfName', () => {
  it("uses the XML file's name with a .pdf extension", () => {
    expect(pdfExport.suggestedPdfName('xml/invoice.xml')).toBe('invoice.pdf');
    expect(pdfExport.suggestedPdfName('xml/sub/folder/report.v2.xml')).toBe('report.v2.pdf');
    expect(pdfExport.suggestedPdfName('C:\\ws\\xml\\letter.xml')).toBe('letter.pdf');
  });

  it('uses another extension when asked', () => {
    expect(pdfExport.suggestedPdfName('xml/invoice.xml', '.fo')).toBe('invoice.fo');
  });

  it('falls back to output.pdf without a usable name', () => {
    expect(pdfExport.suggestedPdfName('')).toBe('output.pdf');
    expect(pdfExport.suggestedPdfName('xml/.xml')).toBe('output.pdf');
  });
});

describe('isPreviewFo', () => {
  it("accepts an existing FO file in this instance's preview folder, and nothing else", () => {
    const userData = makeTempDir();
    const pdf = makePreview(userData);
    const fo = pdfOutput.foPathFor(pdf);
    expect(pdfExport.isPreviewFo(userData, fo)).toBe(false); // Not there yet
    fs.writeFileSync(fo, '<fo:root/>');
    expect(pdfExport.isPreviewFo(userData, fo)).toBe(true);
    expect(pdfExport.isPreviewFo(userData, pdf)).toBe(false);
    expect(pdfExport.isPreviewPdf(userData, fo)).toBe(false);
    const outside = write(makeTempDir(), 'x.fo', '<fo:root/>');
    expect(pdfExport.isPreviewFo(userData, outside)).toBe(false);
  });
});

describe('isPreviewPdf', () => {
  it("accepts an existing PDF in this instance's preview folder", () => {
    const userData = makeTempDir();
    const preview = makePreview(userData);
    expect(pdfExport.isPreviewPdf(userData, preview)).toBe(true);
    expect(pdfExport.isPreviewPdf(userData, preview.toUpperCase())).toBe(true);
  });

  it('rejects files outside the preview folder, missing files and non-PDFs', () => {
    const userData = makeTempDir();
    const preview = makePreview(userData);
    const elsewhere = write(makeTempDir(), 'secret.pdf', '%PDF');
    const notPdf = write(path.dirname(preview), 'notes.txt', 'x');

    expect(pdfExport.isPreviewPdf(userData, elsewhere)).toBe(false);
    expect(pdfExport.isPreviewPdf(userData, notPdf)).toBe(false);
    expect(pdfExport.isPreviewPdf(userData, path.join(path.dirname(preview), 'preview-1.pdf'))).toBe(false);
    expect(pdfExport.isPreviewPdf(userData, '')).toBe(false);
    // Climbing out with .. doesn't get past the check
    expect(pdfExport.isPreviewPdf(userData, path.join(path.dirname(preview), '..', '..', '..', '..', path.basename(elsewhere)))).toBe(false);
  });

  it("rejects another instance's previews", () => {
    const userData = makeTempDir();
    const preview = makePreview(userData);
    expect(pdfExport.isPreviewPdf(userData, preview, process.pid + 1)).toBe(false);
  });
});

describe('exportPdf', () => {
  it('copies the preview, overwriting an existing file', () => {
    const userData = makeTempDir();
    const preview = makePreview(userData, '%PDF new');
    const dest = write(makeTempDir(), 'out/invoice.pdf', 'old');
    pdfExport.exportPdf(preview, dest);
    expect(fs.readFileSync(dest, 'utf-8')).toBe('%PDF new');
    expect(fs.existsSync(preview)).toBe(true);
  });

  it('does nothing when saving the preview onto itself', () => {
    const preview = makePreview(makeTempDir(), '%PDF same');
    pdfExport.exportPdf(preview, preview);
    expect(fs.readFileSync(preview, 'utf-8')).toBe('%PDF same');
  });

  it('fails when the destination folder does not exist', () => {
    const preview = makePreview(makeTempDir());
    expect(() => pdfExport.exportPdf(preview, path.join(makeTempDir(), 'missing', 'a.pdf'))).toThrow();
  });
});

describe('copyForViewer', () => {
  it("copies into its own folder under this instance's preview folder, keeping the file name", () => {
    const userData = makeTempDir();
    const preview = makePreview(userData, '%PDF view');
    const first = pdfExport.copyForViewer(userData, preview, 'invoice.pdf');
    const second = pdfExport.copyForViewer(userData, preview, 'invoice.pdf');

    expect(path.basename(first)).toBe('invoice.pdf');
    expect(second).not.toBe(first);
    expect(fs.readFileSync(first, 'utf-8')).toBe('%PDF view');
    const instanceRoot = path.join(userData, pdfOutput.OUTPUT_FOLDER, String(process.pid));
    expect(first.startsWith(instanceRoot + path.sep)).toBe(true);

    // Regenerating deletes older previews but leaves the viewer's copies alone
    const newer = makePreview(userData);
    pdfOutput.removeOlderOutputs(newer);
    expect(fs.existsSync(preview)).toBe(false);
    expect(fs.existsSync(first)).toBe(true);
  });

  it("can't be used to write outside its folder", () => {
    const userData = makeTempDir();
    const preview = makePreview(userData);
    const copy = pdfExport.copyForViewer(userData, preview, '..\\..\\escape.pdf');
    expect(path.basename(copy)).toBe('escape.pdf');
    expect(copy.startsWith(path.join(userData, pdfOutput.OUTPUT_FOLDER, String(process.pid)) + path.sep)).toBe(true);
  });

  it('is removed with the rest of an exited instance\'s previews', () => {
    const userData = makeTempDir();
    const preview = makePreview(userData);
    const copy = pdfExport.copyForViewer(userData, preview, 'a.pdf', 999999);
    pdfOutput.clearStaleOutputs(userData, () => false);
    expect(fs.existsSync(copy)).toBe(false);
  });
});

describe('snapshotForSave', () => {
  it('saves the PDF that was shown even if a regeneration deletes the preview while the dialog is open', () => {
    const userData = makeTempDir();
    const preview = makePreview(userData, '%PDF shown');
    const snapshot = pdfExport.snapshotForSave(userData, preview);

    // Auto-generate runs while the save dialog is open: a new preview replaces the old one
    const newer = makePreview(userData, '%PDF newer');
    pdfOutput.removeOlderOutputs(newer);
    expect(fs.existsSync(preview)).toBe(false);
    expect(fs.existsSync(snapshot)).toBe(true);

    const dest = path.join(makeTempDir(), 'invoice.pdf');
    pdfExport.exportPdf(snapshot, dest);
    expect(fs.readFileSync(dest, 'utf-8')).toBe('%PDF shown');

    pdfExport.discardSnapshot(snapshot);
    expect(fs.existsSync(path.dirname(snapshot))).toBe(false);
    expect(fs.existsSync(newer)).toBe(true);
  });

  it("is taken inside this instance's preview folder, so it is never left behind for good", () => {
    const userData = makeTempDir();
    const preview = makePreview(userData);
    const snapshot = pdfExport.snapshotForSave(userData, preview, 999999);
    expect(snapshot.startsWith(path.join(userData, pdfOutput.OUTPUT_FOLDER, '999999') + path.sep)).toBe(true);
    pdfOutput.clearStaleOutputs(userData, () => false);
    expect(fs.existsSync(snapshot)).toBe(false);
  });

  it('discardSnapshot ignores a snapshot that is already gone', () => {
    expect(() => pdfExport.discardSnapshot(path.join(makeTempDir(), 'gone', 'x.pdf'))).not.toThrow();
  });
});

describe('defaultSaveFolder', () => {
  it('uses the last folder saved to for this workspace', () => {
    const ws = makeTempDir();
    const last = makeTempDir();
    const folders = { [pdfExport.workspaceKey(ws)]: last };
    expect(pdfExport.defaultSaveFolder(folders, ws)).toBe(last);
    // Same workspace written differently
    expect(pdfExport.defaultSaveFolder(folders, ws.toUpperCase() + path.sep)).toBe(last);
  });

  it('falls back to the workspace folder if there is none or it was deleted', () => {
    const ws = makeTempDir();
    expect(pdfExport.defaultSaveFolder({}, ws)).toBe(ws);
    const folders = { [pdfExport.workspaceKey(ws)]: path.join(ws, 'deleted') };
    expect(pdfExport.defaultSaveFolder(folders, ws)).toBe(ws);
  });

  it('keeps workspaces apart', () => {
    const a = makeTempDir();
    const b = makeTempDir();
    const folders = { [pdfExport.workspaceKey(a)]: makeTempDir() };
    expect(pdfExport.defaultSaveFolder(folders, b)).toBe(b);
  });
});
