import { Diagnostic } from './types';

// Helpers for the errors and warnings a PDF generation reports (see Diagnostic in types.ts).
// Diagnostic files are absolute Windows paths; open files are too, but either may differ in case or
// separators, so paths are compared normalized.

const normalize = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

/** Whether two absolute paths name the same file */
export const isSameFile = (a: string, b: string): boolean => normalize(a) === normalize(b);

/**
 * The diagnostic file's path relative to the workspace, with forward slashes (`xsl/common/layout.xsl`),
 * or null if it isn't inside the workspace.
 */
export function workspaceRelativePath(file: string | undefined, workspacePath: string): string | null {
  if (!file || !workspacePath) return null;
  const root = normalize(workspacePath) + '\\';
  if (!normalize(file).startsWith(root)) return null;
  return file.replace(/\//g, '\\').slice(root.length).replace(/\\/g, '/');
}

/** Whether the diagnostic is located in the FO file a generation produced (in the app's preview folder) */
export const isInGeneratedFo = (d: Diagnostic): boolean => d.source === 'fo' && !!d.file && /\.fo$/i.test(d.file);

/** Whether clicking the diagnostic can open its file at its line: a workspace file, or the generated FO */
export const canOpenDiagnostic = (d: Diagnostic, workspacePath: string): boolean =>
  d.line !== undefined && (isInGeneratedFo(d) || workspaceRelativePath(d.file, workspacePath) !== null);

/**
 * "xsl/invoice.xsl:12:5", "generated FO:40:7", the absolute path when outside the workspace, or ""
 * without a file
 */
export function formatLocation(d: Diagnostic, workspacePath: string): string {
  if (!d.file) return '';
  const name = isInGeneratedFo(d) ? 'generated FO' : workspaceRelativePath(d.file, workspacePath) ?? d.file;
  if (d.line === undefined) return name;
  return d.column !== undefined ? `${name}:${d.line}:${d.column}` : `${name}:${d.line}`;
}

export function countBySeverity(diagnostics: Diagnostic[]): { errors: number; warnings: number } {
  const errors = diagnostics.filter(d => d.severity === 'error').length;
  return { errors, warnings: diagnostics.length - errors };
}

/** "2 errors, 1 warning", or "" if there are none */
export function summary(diagnostics: Diagnostic[]): string {
  const { errors, warnings } = countBySeverity(diagnostics);
  const parts: string[] = [];
  if (errors) parts.push(`${errors} error${errors === 1 ? '' : 's'}`);
  if (warnings) parts.push(`${warnings} warning${warnings === 1 ? '' : 's'}`);
  return parts.join(', ');
}

/** The parts of a Monaco text model the markers need */
export interface MarkerModel {
  getLineCount(): number;
  getLineFirstNonWhitespaceColumn(line: number): number;
  getLineMaxColumn(line: number): number;
}

export interface Marker {
  severity: number;
  message: string;
  source: string;
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}

/**
 * Monaco markers for the diagnostics located in filePath. Each underlines its whole line: the columns
 * parsers report usually point at the end of a tag, which would underline a single character.
 * Lines past the end of the file (it changed since) go on the last line.
 */
export function markersForFile(
  diagnostics: Diagnostic[],
  filePath: string,
  model: MarkerModel,
  severity: { Error: number; Warning: number }
): Marker[] {
  const lineCount = model.getLineCount();
  return diagnostics
    .filter(d => d.file && d.line !== undefined && isSameFile(d.file, filePath))
    .map(d => {
      const line = Math.min(Math.max(1, d.line!), lineCount);
      const first = model.getLineFirstNonWhitespaceColumn(line);
      const max = model.getLineMaxColumn(line);
      return {
        severity: d.severity === 'error' ? severity.Error : severity.Warning,
        message: d.message,
        source: d.source === 'xml' ? 'XML' : d.source === 'xslt' ? 'XSLT' : 'FOP',
        startLineNumber: line,
        // An empty line has no non-whitespace column (0)
        startColumn: first > 0 ? first : 1,
        endLineNumber: line,
        endColumn: max,
      };
    });
}
