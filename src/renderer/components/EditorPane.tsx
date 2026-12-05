import { useEffect, useRef } from 'react';
import Editor from '@monaco-editor/react';
import { OpenFile } from '../types';

interface EditorPaneProps {
  openFiles: OpenFile[];
  activeFileIndex: number;
  onEditorChange: (value: string | undefined) => void;
  onEditorMount: (editor: any) => void;
  onCloseFile: (index: number) => void;
  onSelectFile: (index: number) => void;
}

// Each open file has its own Monaco model, identified by modelId. The one editor instance switches
// between models when the active tab changes, so each file keeps its undo history, cursor, selection
// and scroll position. @monaco-editor/react does the switching and view-state saving for the `path` prop.
const MODEL_AUTHORITY = 'open-file';

/** Path that @monaco-editor/react turns into the file's model URI */
export const editorModelPath = (file: OpenFile) => `inmemory://${MODEL_AUTHORITY}/${file.modelId}.xml`;

const modelIdOf = (uri: { authority: string; path: string }): string | null =>
  uri.authority === MODEL_AUTHORITY ? uri.path.replace(/^\//, '').replace(/\.xml$/, '') : null;

/** Whether the editor currently shows this file's model */
export const isEditorShowing = (editor: any, file: OpenFile): boolean => {
  const uri = editor?.getModel?.()?.uri;
  return !!uri && modelIdOf(uri) === file.modelId;
};

export const EditorPane = ({
  openFiles,
  activeFileIndex,
  onEditorChange,
  onEditorMount,
  onCloseFile,
  onSelectFile,
}: EditorPaneProps) => {
  const activeFile = activeFileIndex >= 0 ? openFiles[activeFileIndex] : null;
  const monacoRef = useRef<any>(null);

  // Dispose of the models of files that are no longer open (closed tabs, other workspace), so a file
  // opened again starts from its current content. Runs after the editor has switched to the new
  // active model, because child effects run first.
  useEffect(() => {
    const monaco = monacoRef.current;
    if (!monaco) return;
    const open = new Set(openFiles.map(f => f.modelId));
    for (const model of monaco.editor.getModels()) {
      const id = modelIdOf(model.uri);
      if (id !== null && !open.has(id) && !model.isDisposed()) {
        model.dispose();
      }
    }
  }, [openFiles]);

  if (openFiles.length === 0) {
    return (
      <div className="editor-area">
        <p className="placeholder-text">No files open. Click a file in the explorer to edit.</p>
      </div>
    );
  }

  return (
    <div className="editor-area">
      {/* Inner File Tabs */}
      <div className="inner-file-tabs">
        {openFiles.map((file, index) => (
          <div
            key={file.modelId}
            className={`inner-tab ${activeFileIndex === index ? 'active' : ''}`}
            onClick={() => onSelectFile(index)}
          >
            <span className="tab-name">
              {file.isDirty && <span className="dirty-indicator">● </span>}
              {file.name}
            </span>
            <button
              className="tab-close"
              onClick={(e) => {
                e.stopPropagation();
                onCloseFile(index);
              }}
            >
              ×
            </button>
          </div>
        ))}
      </div>

      {/* Monaco Editor: created once, switches models via `path` */}
      {activeFile && (
        <div className="editor-container-monaco">
          <Editor
            height="100%"
            language="xml"
            theme="vs-dark"
            path={editorModelPath(activeFile)}
            value={activeFile.content}
            onChange={onEditorChange}
            onMount={(editor, monaco) => {
              monacoRef.current = monaco;
              onEditorMount(editor);
            }}
            options={{
              minimap: { enabled: false },
              fontSize: 14,
              wordWrap: 'on',
              automaticLayout: true,
              guides: {
                indentation: false,
              },
            }}
          />
        </div>
      )}
    </div>
  );
};
