# FOP Live Editor

A desktop application for editing and previewing XSL-FO transformations in real-time. Built with Electron, React, Vite, and Apache FOP.

## Demo
![Demo](assets/demo.gif)

## Features

- 🗃️ **Workspaces** - Several workspaces in tabs, each with its own files, selection and settings
- 📝 **XML/XSL editor** - The Monaco (VS Code) editor, with:
  - well-formedness errors marked as you type, before any generation
  - end tags inserted as you type, and renaming a tag renames its partner
  - Format Document (`Shift+Alt+F`), which only changes whitespace that can't change the PDF
- 👁️ **Live PDF preview** - A long-running FOP server renders the PDF in the app. Regenerating keeps your zoom and scroll position. The preview shows which XML and XSL produced it.
- ⚡ **Auto-generate** - Regenerates the PDF when a file changes, in the app or in another editor
- 🎯 **Errors where they are** - XSLT and FOP errors and warnings are listed with their file and line. Click one to open the file at that line, which is also marked in the editor.
- 🧾 **Generated FO** - Open the XSL-FO that the stylesheet produced (read-only), and save it with **Save FO As**
- ⏱️ **Timeouts and Cancel** - A stylesheet that loops forever or runs out of memory doesn't hang the app. Cancel a running generation, and set the timeout and memory limit in Settings.
- 🔤 **FOP configuration** - A `fop.xconf` per workspace for custom fonts, PDF/A and more
- 🔧 **Your own FOP or Java** - Use the bundled FOP 2.12 and JRE, or point the app at your own installs
- 🗂️ **File explorer** - Create, rename, move and delete files and folders
- 🔍 **Search** - Workspace-wide search with regex support
- 💾 **Export** - Save the PDF, or open it in your default PDF viewer
- 🛡️ **No lost edits** - The app asks before closing, switching workspaces or reloading a changed file over unsaved edits
- 🔄 **Auto-updates** - Built-in update notifications and installation

## Download

**[Download the latest release](https://github.com/bogdan-lefter09/fop-live-editor/releases)** - Windows x64 installer and portable ZIP available

The installer isn't signed, so Windows may warn that the publisher is unknown. Choose **More info > Run anyway** to continue.

### Known limits

- The bundled setup supports XSLT 1.0, not 2.0 or 3.0.
- You can't pass values for a stylesheet's parameters (`xsl:param`), so it always runs with their defaults.

## Prerequisites

Before running this application, you need to download and set up the bundled resources:

### 1. Java Runtime Environment (JRE)

Download Eclipse Temurin JRE 8+ for Windows x64 from [Adoptium](https://adoptium.net/):
- Choose: **JRE** (not JDK), **Windows x64**, **Version 8 or higher**
- Extract the downloaded archive
- Copy the extracted JRE folder to: `assets/bundled/jre/`
- Verify the structure: `assets/bundled/jre/bin/java.exe` should exist

### 2. Apache FOP

Download Apache FOP 2.12 binary distribution from [Apache FOP Downloads](https://xmlgraphics.apache.org/fop/download.html):
- Download the binary distribution (not source)
- Extract the downloaded archive
- If you have an older version there, delete `assets/bundled/fop/build/` and `assets/bundled/fop/lib/` first: the app loads every JAR in them
- Copy the contents of `fop-2.12/fop/` to: `assets/bundled/fop/`
- Verify the structure:
  - `assets/bundled/fop/build/fop-2.12.jar`
  - `assets/bundled/fop/lib/` (containing dependency JARs)

### 3. A JDK, to build FopServer

The app talks to FOP through a small Java server, `assets/bundled/fop/server/FopServer.java`, which has to be compiled once (see Setup). That needs a JDK 8 or newer (the JRE above has no compiler), found through `JAVA_HOME`, `FOP_JAVA_HOME` or `javac` on `PATH`. The server is always compiled for Java 8, so it runs on the bundled JRE whichever JDK compiles it.

## Setup

1. **Clone the repository:**
   ```bash
   git clone https://github.com/bogdan-lefter09/fop-live-editor.git
   cd fop-live-editor
   ```

2. **Install dependencies:**
   ```bash
   npm install
   ```

3. **Set up bundled resources** (see Prerequisites above)

4. **Build FopServer:**
   ```bash
   npm run build:fop-server
   ```
   This downloads `gson-2.10.1.jar` from Maven Central into `assets/bundled/fop/server/` if it isn't there (and checks its SHA-256), then compiles the `FopServer*.class` files next to it. Without them, PDF generation fails. Run it again after changing `FopServer.java`. `npm run package` runs it for you.

5. **Run in development mode:**
   ```bash
   npm run dev
   ```

## Usage

1. **Create or open a workspace** - Click **New Workspace**, or use **File > Open Folder as Workspace**. A workspace is a folder with `xml/` and `xsl/` subfolders.
2. **Edit files** - Open files from the file explorer and edit them in the editor
3. **Select the XML and XSL** - Choose them in the toolbar dropdowns
4. **Generate the PDF** - Click **Generate PDF**, or turn on **Auto-generate**
5. **Fix problems** - Open the Output / Errors panel and click a problem to go to its line
6. **File operations** - Right-click in the explorer to create, rename and delete files and folders

### FOP configuration (fonts, PDF/A, ...)

If the workspace folder contains a `fop.xconf`, FOP uses it for every PDF generated in that workspace. Use it to register custom fonts, produce PDF/A or PDF/UA, or set the target resolution. See the [FOP configuration reference](https://xmlgraphics.apache.org/fop/2.12/configuration.html). New workspaces get a commented example that shows how to register a font folder. To edit it in the app, use **File > Open FOP Configuration**, which writes the example first if the workspace has no configuration yet.

- Relative paths in `fop.xconf` (`<base>`, `<font-base>`, `<hyphenation-base>`, font `<directory>`, `embed-url` and the renderer's `<output-profile>` ICC profile) resolve against the folder that contains `fop.xconf`.
- Relative paths in the FO, such as `fo:external-graphic` images, still resolve against the `xsl/` folder, unless `fop.xconf` sets `<base>`.
- Changes to `fop.xconf` apply on the next generation, without restarting the app. With auto-generate on, saving it (in the app or elsewhere) regenerates the PDF.
- To use a configuration file somewhere else, set `fopConfigFile` in the workspace's `.fop-editor-workspace.json`. The path can be relative to the workspace or absolute, for example `"fopConfigFile": "config/print.xconf"`.

## Troubleshooting

**Every generation fails with "The FOP server stopped unexpectedly", followed by `Could not find or load main class FopServer` or a `NoClassDefFoundError` for `com/google/gson`**
FopServer hasn't been compiled. Run `npm run build:fop-server`, then restart the app.

**`npm run build:fop-server` can't find `javac`**
Install a JDK 8 or newer and set `JAVA_HOME` (or `FOP_JAVA_HOME`) to its folder, or put its `bin` folder on `PATH`. A JRE is not enough.

**A generation fails with "timed out" or "ran out of memory"**
The FOP server is restarted automatically, so the next generation works. If the document really is that large, raise **Timeout (seconds)** or **Maximum memory (MB)** in Settings > PDF Generation. Both apply without restarting the app. If the stylesheet loops forever, fix the loop. You can stop a running generation with **Cancel**.

**An image or other file referenced from the FO isn't found**
Relative paths in the FO resolve against the workspace's `xsl/` folder, not the XML file. Set `<base>` in `fop.xconf` to change this.

**A font isn't used, and there is a warning about it**
FOP only knows the fonts that are registered in `fop.xconf`. See [FOP configuration](#fop-configuration-fonts-pdfa-) above.

**A file doesn't open or save because of its encoding**
The app keeps each file in the encoding given in its XML declaration (UTF-8 if there is none). If the file's content doesn't match, correct the declaration or convert the file in another editor. If a character doesn't exist in that encoding, write it as a character reference (`&#8364;` for €), or change the declaration to `encoding="UTF-8"`, which converts the file when you save it.

**A different FOP version or JRE chosen in Settings doesn't take effect**
These take effect after the app restarts. The app offers to restart when you save the change.

**The editor marks an error but the PDF generates**
The marker comes from the XML check that runs as you type. It covers the file as it is in the editor, including unsaved edits, while generation uses the saved file.

## Project Structure

```
fop-live-editor/
├── assets/bundled/        # Bundled JRE + FOP (not in git), and fop/server/FopServer.java
├── examples/              # Sample XML/XSL files (copied to new workspaces)
├── scripts/               # build-fop-server.mjs, release-notes.mjs
├── src/
│   ├── main/              # Electron main process
│   └── renderer/          # React UI with the Monaco editor and the pdf.js preview
├── tests/                 # Vitest (unit, components, integration) and Playwright (e2e)
├── release/               # Built installers (generated)
└── package.json
```

## Scripts

- `npm run dev` - Start development server with hot reload
- `npm run build` - Build for production
- `npm run build:fop-server` - Compile `FopServer.java` (and download gson if it's missing)
- `npm run package` - Package the app for Windows (creates installer)
- `npm run preview` - Preview production build

## Technology Stack

- **Electron** + **React** + **Vite** + **TypeScript**
- **Monaco Editor** - VS Code editor component
- **pdf.js** - PDF preview
- **Persistent FOP Server** - Custom Java server for fast PDF generation
- **Eclipse Temurin JRE 8+** - Bundled Java runtime

## Building for Production

To create a distributable package:

```bash
npm run package
```

This will create an installer in the `release/` folder.

## Releasing

1. Merge a PR into `main` that raises the version (`npm version <version> --no-git-tag-version`) and adds its section to `CHANGELOG.md`. That section becomes the release notes.
2. On GitHub, open **Actions > Release** and choose **Run workflow** on `main`. It runs every check and test, builds the installer and the ZIP with a fixed FOP and JRE, and creates a draft release.
3. Install the draft's installer and try it. If something is wrong, delete the draft, fix it on `main` and run the workflow again.
4. Publish the draft. This creates the tag, and the app starts offering the update.

## Notes

- Bundled JRE and FOP not included in repository (download separately)
- Workspaces store settings in `.fop-editor-workspace.json`
- Windows x64 only, portable ZIP and NSIS installer available

## Testing

| Command | What it runs |
|---|---|
| `npm test` | Unit, component and integration tests (Vitest) |
| `npm run test:unit` / `test:components` / `test:integration` | A single layer |
| `npm run test:e2e` | Builds the app, then Playwright drives the real Electron app |

The integration tests and the E2E tests that generate PDFs need a real FOP. They use the bundled setup in `assets/bundled/` (see setup above) and are skipped if it is missing. Override with `FOP_DIR`, `GSON_JAR` and `FOP_JAVA_HOME`/`JAVA_HOME`. They also need a JDK with `javac` (via `JAVA_HOME` or `FOP_JAVA_HOME`) to compile `FopServer.java`; the bundled JRE has no compiler.

To run every layer with nothing skipped: `.\tests\run-all.ps1 -JavaHome <JDK dir>` (fails early if FOP, gson or a JDK is missing).

## License

FOP Live Editor is licensed under the [GNU General Public License](LICENSE), version 3 or any later version. The bundled Apache FOP and Java runtime keep their own licenses.
