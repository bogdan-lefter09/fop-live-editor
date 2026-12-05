// monaco-editor ships no type declarations for its core-only entry point (the editor without the
// bundled languages, see monacoSetup.ts). It exports the same API as the full package.
declare module 'monaco-editor/esm/vs/editor/edcore.main' {
  export * from 'monaco-editor';
}
