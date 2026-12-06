// Connects the XML editing functions in xmlEditing.ts to Monaco
import type * as Monaco from 'monaco-editor';
import { checkWellFormed, formatXml, matchingTagNames, tagToClose } from './xmlEditing';

type MonacoApi = typeof Monaco;

/** Owner of the markers for well-formedness errors, found while typing */
export const WELL_FORMED_MARKER_OWNER = 'xml-well-formed';

// How long typing has to pause before the file is checked
const CHECK_DELAY_MS = 300;

/** Format Document (Shift+Alt+F) and linked renaming of a start tag and its end tag. Register once. */
export function registerXmlLanguageFeatures(monaco: MonacoApi) {
  monaco.languages.registerDocumentFormattingEditProvider('xml', {
    provideDocumentFormattingEdits(model, options) {
      const text = model.getValue(monaco.editor.EndOfLinePreference.LF);
      const formatted = formatXml(text, options.insertSpaces ? ' '.repeat(options.tabSize) : '\t');
      // Not well-formed: the marker says why, and there is nothing safe to format
      if (formatted === null || formatted === text) return [];
      return [{ range: model.getFullModelRange(), text: formatted }];
    },
  });

  // Used while the editor's linkedEditing option is on
  monaco.languages.registerLinkedEditingRangeProvider('xml', {
    provideLinkedEditingRanges(model, position) {
      const ranges = matchingTagNames(model.getValue(), model.getOffsetAt(position));
      if (!ranges) return null;
      return {
        ranges: ranges.map(r => monaco.Range.fromPositions(model.getPositionAt(r.start), model.getPositionAt(r.end))),
        wordPattern: /[^\s/>"'=<]+/,
      };
    },
  });
}

/** Markers for the model's first well-formedness error, if it has one */
export function wellFormedMarkers(monaco: MonacoApi, model: Monaco.editor.ITextModel): Monaco.editor.IMarkerData[] {
  const problem = checkWellFormed(model.getValue());
  if (!problem) return [];
  const start = model.getPositionAt(problem.start);
  const end = model.getPositionAt(problem.end);
  return [{
    severity: monaco.MarkerSeverity.Error,
    message: problem.message,
    source: 'XML',
    startLineNumber: start.lineNumber,
    startColumn: start.column,
    endLineNumber: end.lineNumber,
    endColumn: end.column,
  }];
}

/**
 * For one editor: checks each file shown for well-formedness as the user types, and inserts the end
 * tag when the user completes a start tag. Returns a function that stops both.
 */
export function attachXmlEditing(monaco: MonacoApi, editor: Monaco.editor.IStandaloneCodeEditor): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const check = () => {
    const model = editor.getModel();
    if (model && !model.isDisposed()) {
      monaco.editor.setModelMarkers(model, WELL_FORMED_MARKER_OWNER, wellFormedMarkers(monaco, model));
    }
  };

  const contentListener = editor.onDidChangeModelContent(event => {
    clearTimeout(timer);
    timer = setTimeout(check, CHECK_DELAY_MS);
    closeTag(event);
  });
  const modelListener = editor.onDidChangeModel(() => {
    clearTimeout(timer);
    check();
  });
  check();

  function closeTag(event: Monaco.editor.IModelContentChangedEvent) {
    if (event.isUndoing || event.isRedoing || event.isFlush || event.changes.length !== 1) return;
    const change = event.changes[0];
    // Typed '>' (or overtyped the '>' that Monaco inserted after '<')
    if (change.text !== '>') return;
    const model = editor.getModel();
    if (!model || editor.getOption(monaco.editor.EditorOption.readOnly)) return;
    const text = model.getValue();
    const offset = change.rangeOffset + 1;
    const name = tagToClose(text.slice(0, offset), text.slice(offset));
    if (!name) return;
    const version = model.getVersionId();
    // The model can't be edited from inside its change event
    setTimeout(() => {
      if (editor.getModel() !== model || model.getVersionId() !== version) return;
      const at = model.getPositionAt(offset);
      const cursor = new monaco.Selection(at.lineNumber, at.column, at.lineNumber, at.column);
      editor.executeEdits('auto-close-tag', [{ range: cursor, text: `</${name}>` }], [cursor]);
    });
  }

  return () => {
    clearTimeout(timer);
    contentListener.dispose();
    modelListener.dispose();
  };
}
