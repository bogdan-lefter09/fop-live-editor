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
}

let lastModelId = 0;
/** New id for OpenFile.modelId */
export function newModelId(): string {
  return String(++lastModelId);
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
