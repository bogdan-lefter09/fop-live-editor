import { describe, expect, it } from 'vitest';
import { canOpenDiagnostic, countBySeverity, formatLocation, isInGeneratedFo, isSameFile, markersForFile, summary, workspaceRelativePath } from '../../src/renderer/diagnostics';
import type { Diagnostic } from '../../src/renderer/types';

const ws = 'C:\\Work\\Invoices';

describe('isSameFile', () => {
  it('ignores case and separator style, like Windows', () => {
    expect(isSameFile('C:\\Work\\a.xsl', 'c:/work/A.XSL')).toBe(true);
    expect(isSameFile('C:\\Work\\a.xsl', 'C:\\Work\\b.xsl')).toBe(false);
  });
});

describe('workspaceRelativePath', () => {
  it('gives the workspace-relative path with forward slashes', () => {
    expect(workspaceRelativePath('C:\\Work\\Invoices\\xsl\\common\\layout.xsl', ws)).toBe('xsl/common/layout.xsl');
    expect(workspaceRelativePath('c:/work/invoices/xml/a.xml', ws)).toBe('xml/a.xml');
    expect(workspaceRelativePath('C:\\Work\\Invoices\\xml\\a.xml', ws + '\\')).toBe('xml/a.xml');
  });

  it('is null outside the workspace, including folders that only start with its name', () => {
    expect(workspaceRelativePath('C:\\Work\\Other\\a.xsl', ws)).toBeNull();
    expect(workspaceRelativePath('C:\\Work\\Invoices2\\a.xsl', ws)).toBeNull();
    expect(workspaceRelativePath(undefined, ws)).toBeNull();
    expect(workspaceRelativePath('C:\\Work\\Invoices\\a.xsl', '')).toBeNull();
  });
});

describe('formatLocation', () => {
  const at = (over: Partial<Diagnostic>): Diagnostic => ({ severity: 'error', source: 'xslt', message: 'm', ...over });

  it('shows file, line and column as far as known', () => {
    expect(formatLocation(at({ file: `${ws}\\xsl\\a.xsl`, line: 12, column: 5 }), ws)).toBe('xsl/a.xsl:12:5');
    expect(formatLocation(at({ file: `${ws}\\xsl\\a.xsl`, line: 12 }), ws)).toBe('xsl/a.xsl:12');
    expect(formatLocation(at({ file: `${ws}\\xsl\\a.xsl` }), ws)).toBe('xsl/a.xsl');
    expect(formatLocation(at({}), ws)).toBe('');
  });

  it('keeps the absolute path for files outside the workspace', () => {
    expect(formatLocation(at({ file: 'D:\\shared\\x.xsl', line: 1 }), ws)).toBe('D:\\shared\\x.xsl:1');
  });

  it('names the generated FO instead of showing its path in the app folder', () => {
    const fo = 'C:\\Users\\me\\AppData\\Roaming\\app\\pdf-output\\1\\abc\\preview-7.fo';
    expect(formatLocation(at({ source: 'fo', file: fo, line: 40, column: 7 }), ws)).toBe('generated FO:40:7');
  });
});

describe('canOpenDiagnostic', () => {
  const at = (over: Partial<Diagnostic>): Diagnostic => ({ severity: 'error', source: 'xslt', message: 'm', line: 3, ...over });
  const fo = 'C:\\app\\pdf-output\\1\\abc\\preview-7.fo';

  it('opens workspace files and the generated FO, when there is a line', () => {
    expect(canOpenDiagnostic(at({ file: `${ws}\\xsl\\a.xsl` }), ws)).toBe(true);
    expect(canOpenDiagnostic(at({ source: 'fo', file: fo }), ws)).toBe(true);
    expect(isInGeneratedFo(at({ source: 'fo', file: fo }))).toBe(true);
  });

  it('does not open files outside the workspace, problems without a line, or FOP problems without a file', () => {
    expect(canOpenDiagnostic(at({ file: 'D:\\shared\\x.xsl' }), ws)).toBe(false);
    expect(canOpenDiagnostic(at({ file: `${ws}\\xsl\\a.xsl`, line: undefined }), ws)).toBe(false);
    expect(canOpenDiagnostic(at({ source: 'fo', file: undefined }), ws)).toBe(false);
    expect(isInGeneratedFo(at({ source: 'xslt', file: fo }))).toBe(false);
  });
});

describe('summary', () => {
  const d = (severity: 'error' | 'warning'): Diagnostic => ({ severity, source: 'fo', message: 'm' });

  it('counts errors and warnings', () => {
    expect(countBySeverity([d('error'), d('warning'), d('warning')])).toEqual({ errors: 1, warnings: 2 });
    expect(summary([d('error'), d('warning'), d('warning')])).toBe('1 error, 2 warnings');
    expect(summary([d('error'), d('error')])).toBe('2 errors');
    expect(summary([d('warning')])).toBe('1 warning');
    expect(summary([])).toBe('');
  });
});

describe('markersForFile', () => {
  // Three lines: "  <a>" (first non-blank column 3, max 6), "" (empty), "<b/>"
  const lines = ['  <a>', '', '<b/>'];
  const model = {
    getLineCount: () => lines.length,
    getLineFirstNonWhitespaceColumn: (n: number) => (lines[n - 1].search(/\S/) + 1),
    getLineMaxColumn: (n: number) => lines[n - 1].length + 1,
  };
  const severity = { Error: 8, Warning: 4 };
  const file = `${ws}\\xsl\\a.xsl`;

  it('underlines the whole line of each diagnostic in the file', () => {
    const markers = markersForFile([
      { severity: 'error', source: 'xslt', message: 'bad', file: file.toLowerCase(), line: 1, column: 6 },
      { severity: 'warning', source: 'xml', message: 'meh', file, line: 3 },
    ], file, model, severity);
    expect(markers).toEqual([
      { severity: 8, message: 'bad', source: 'XSLT', startLineNumber: 1, startColumn: 3, endLineNumber: 1, endColumn: 6 },
      { severity: 4, message: 'meh', source: 'XML', startLineNumber: 3, startColumn: 1, endLineNumber: 3, endColumn: 5 },
    ]);
  });

  it('skips diagnostics of other files or without a line', () => {
    expect(markersForFile([
      { severity: 'error', source: 'xslt', message: 'other', file: `${ws}\\xsl\\b.xsl`, line: 1 },
      { severity: 'error', source: 'xslt', message: 'no line', file },
      { severity: 'warning', source: 'fo', message: 'no file' },
    ], file, model, severity)).toEqual([]);
  });

  it('copes with empty lines and lines past the end of a file that changed since', () => {
    const markers = markersForFile([
      { severity: 'error', source: 'xslt', message: 'empty', file, line: 2 },
      { severity: 'error', source: 'xslt', message: 'gone', file, line: 40 },
    ], file, model, severity);
    expect(markers.map(m => [m.startLineNumber, m.startColumn, m.endColumn])).toEqual([[2, 1, 1], [3, 1, 5]]);
  });
});
