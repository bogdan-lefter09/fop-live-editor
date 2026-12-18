export interface Workspace {
  id: string;
  name: string;
  path: string;
}

export interface OpenFile {
  path: string;
  name: string;
  content: string;
  isDirty: boolean;
  originalContent: string;
  // Identifies the file's Monaco model (its text, undo history and view state). Unlike path, it stays
  // the same when the file is renamed or moved, so the history survives that too.
  modelId: string;
  // The FO a generation produced (opened from a problem in it): shown read-only, never saved or restored
  readOnly?: boolean;
}

let lastModelId = 0;
/** New id for OpenFile.modelId */
export function newModelId(): string {
  return String(++lastModelId);
}

/** The PDF a workspace's preview shows */
export interface PreviewPdf {
  // file:// URL for the viewer, with a timestamp to defeat caching
  url: string;
  // The generated file (in the app's preview folder)
  path: string;
  // Workspace-relative XML file it was generated from, e.g. xml/invoice.xml (names the saved PDF)
  xmlFile: string;
  // Workspace-relative stylesheet it was generated with, e.g. xsl/invoice.xsl
  xslFile: string;
}

/** The FO of a workspace's latest generation that got that far, for Save FO As */
export interface GeneratedFo {
  // In the app's preview folder, next to the PDF
  path: string;
  // Workspace-relative XML file it was generated from (names the saved FO)
  xmlFile: string;
}

/** An error or warning from a PDF generation (see Diagnostic in FopServer.java) */
export interface Diagnostic {
  severity: 'error' | 'warning';
  // Where it comes from: the input XML, the stylesheet, or FOP processing the generated FO
  source: 'xml' | 'xslt' | 'fo';
  message: string;
  // Absolute path; absent when the location isn't known. For source "fo", the generated FO file.
  file?: string;
  line?: number;
  column?: number;
}

export interface FileTreeItem {
  name: string;
  path: string;
  type: 'file' | 'folder';
  children?: FileTreeItem[];
}

export interface WorkspaceFiles {
  xml: FileTreeItem[];
  xsl: FileTreeItem[];
}
