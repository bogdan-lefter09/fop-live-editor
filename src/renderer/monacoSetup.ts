// Bundles Monaco with the app. Without this, @monaco-editor/react downloads Monaco from the jsDelivr
// CDN at runtime, so the editor doesn't load offline. Import this before anything renders an <Editor>.
import { loader } from '@monaco-editor/react';
// The whole editor (find, go to line, command palette, ...) but none of Monaco's ~80 languages
import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main';
// The only language the app uses
import 'monaco-editor/esm/vs/basic-languages/xml/xml.contribution';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import { registerXmlLanguageFeatures } from './xmlLanguage';

// XML has no language service, so the base editor worker is the only one needed
self.MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

loader.config({ monaco });

// Format Document and renaming a tag's partner (see xmlLanguage.ts)
registerXmlLanguageFeatures(monaco);

// E2E tests read the editor's state through this
if (window.electronAPI?.isE2E) {
  (window as any).monaco = monaco;
}
