# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

FOP Live Editor is a Windows x64 Electron app for editing XML/XSL-FO files and previewing the PDF that Apache FOP generates from them.

## Commands

- `npm run dev`: compiles the main process once, then runs Vite (port 5173, strict) and Electron. Only the renderer hot-reloads; restart after changing `src/main/`.
- `npm run build`: type-checks and builds the renderer to `dist/` and the main process to `dist-electron/`. There is no linter.
- `npm test`: runs the Vitest suites (`unit`, `components`, `integration`; run one with `npm run test:unit` etc.). The `integration` suite starts `FopServer` and needs the bundled JRE and FOP. `npm run test:e2e` builds the app and runs Playwright.
- `npx tsc` / `npx tsc -p tsconfig.electron.json --noEmit`: type-check only the renderer / only the main process.
- `npm run package`: builds the NSIS installer and portable ZIP into `release/`. `npm run package:dev` does the same with `.env` loaded (`GH_TOKEN`).

### Releases

`release.yml` is started by hand on `main`. It calls `build-and-test.yml` and creates a draft release with the version from `package.json` and that version's section of `CHANGELOG.md` as the notes. Write the notes for users, not as a list of PRs. The README describes the steps.

### Bundled Java resources

`assets/bundled/` holds the JRE and FOP 2.12 and is gitignored, except for `fop/server/FopServer.java`. See the README for JRE and FOP setup. `fop/server/` also needs `gson-2.10.1.jar` and the compiled `FopServer*.class` files; without them PDF generation fails.

The app runs the `.class` files, so recompile after editing `FopServer.java` with `npm run build:fop-server` (`scripts/build-fop-server.mjs`). It downloads gson if it's missing, finds `javac` through `FOP_JAVA_HOME`, `JAVA_HOME` or `PATH`, and compiles for Java 8, because the bundled JRE is Java 8. `npm run package` runs it first.

## Architecture

### PDF generation

`FopServerClient` in `src/main/fopServer.ts` (no Electron imports, so tests can drive it) runs `FopServer.java` as one long-lived Java process and exchanges newline-delimited JSON with it: commands on stdin, replies on stdout prefixed with `RESPONSE:` and matched by `requestId`. Stdout lines without that prefix are ignored.

Each generation has two steps. XSLT writes the FO to `preview-<n>.fo` next to the preview PDF, then FOP renders that file. That gives FOP's errors a file and line, and is what Save FO As saves. `FoWriter` in `FopServer.java` writes one element per line by breaking lines only inside tags. A normal serializer would either put everything on one line or add whitespace text that can change the PDF. Don't swap it for the stylesheet's `xsl:output` settings.

Generations queue in the client, not in the server's stdin, and only one is sent at a time. That is what makes the rest possible: a newer request for a workspace replaces its older one that hasn't started yet, and a timeout, a Cancel or an out-of-memory reply kills the server and starts a new one. The timeout and heap size are app settings (`src/main/generationSettings.ts`) and apply without an app restart.

Each generation writes a new `preview-<n>.pdf` under `userData/pdf-output/<pid>/<workspace hash>/` (`src/main/pdfOutput.ts`), so a workspace never overwrites a PDF that another one is showing. The renderer shows it with pdf.js (`PdfJsViewer.tsx`), which gets the bytes through the `read-preview-pdf` IPC, not from a `file://` URL. A regeneration loads into the same viewer and keeps the zoom and scroll position. Links in the PDF open in the default browser: the main process refuses every other new window and navigation, so the window only ever shows the app. `webSecurity` is still off, which the iframe needed. Nothing renders from `file://` anymore (the preview's `file://` URL is only a `data-src` for the tests), so it can probably be turned on.

Users can point the app at their own FOP install. It still runs with the bundled JRE and `FopServer`, so `FopServer.java` has to work with older FOP versions (hence the reflection fallbacks). The choice takes effect after an app restart.

### IPC

The renderer has no Node access. Adding or changing an IPC call means editing three files: the handler in `src/main/main.ts`, the bridge in `src/main/preload.ts`, and the `window.electronAPI` types in `src/renderer/vite-env.d.ts`. Nothing checks that they agree.

### Renderer state

`WorkspaceContext.tsx` holds the state and `App.tsx` holds nearly all the logic, passing it to components as props.

- Open files, selected XML/XSL and auto-generate exist only for the active workspace. Switching workspaces reloads them from that workspace's `.fop-editor-workspace.json`, so unsaved edits are lost.
- Most IPC listeners are registered once on mount, so they must read state through the `*Ref` refs, not the state variables.
- The file watcher runs only while auto-generate is on. It both regenerates the PDF and reloads files changed outside the app. `handleSaveFile` records its own saves in `recentlySavedPaths` so the watcher doesn't remount Monaco and wipe the undo history.

### Editor

`xmlEditing.ts` holds the editor's XML logic as pure functions: the well-formedness check (`saxes`), Format Document, and the tag lookups for auto-closing and linked renaming. `xmlLanguage.ts` connects them to Monaco. The formatter only changes whitespace that can't affect the output: it never adds or removes line breaks outside XSLT stylesheets and keeps mixed content as it is. Keep it that way.

### File encodings

`src/main/xmlEncoding.ts` reads and saves files in the encoding of their byte order mark or XML declaration, and refuses anything that wouldn't survive the round trip. Read and write the user's XML through it, never as plain UTF-8.

### Paths

A workspace is a folder with `xml/` and `xsl/` subfolders. Workspace-relative paths use forward slashes (`xsl/common/layout.xsl`), while open files use absolute Windows paths with backslashes. Normalize separators and case before comparing them.

`xsl:import` and `xsl:include` resolve relative to the importing file. The custom `URIResolver` in `FopServer.java`, which looks in the workspace's `xsl/` folder first, is set on the transformer and so only affects runtime `document()` calls.
