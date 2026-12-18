# FOP Live Editor

A desktop application for editing and previewing XSL-FO transformations in real-time. Built with Electron, React, Vite, and Apache FOP.

## Demo
![Demo](assets/demo.gif)

## Features

- � **Workspace System** - Multi-workspace tabs with persistent settings
- 📝 **Monaco Editor** - VS Code editor with XML/XSL syntax highlighting
- 🗂️ **File Explorer** - Hierarchical folder structure with context menu operations
- 👁️ **Live PDF Preview** - Persistent FOP server for fast generation (50-80% faster)
- 🔍 **Full-text Search** - Workspace-wide search with regex support
- ⚡ **Auto-generate** - Optional debounced PDF generation on file save
- 🔄 **Auto-updates** - Built-in update notifications and installation

## Download

**[Download the latest release](https://github.com/bogdan-lefter09/fop-live-editor/releases)** - Windows x64 installer and portable ZIP available

## Prerequisites

Before running this application, you need to download and set up the bundled resources:

### 1. Java Runtime Environment (JRE)

Download Eclipse Temurin JRE 8+ for Windows x64 from [Adoptium](https://adoptium.net/):
- Choose: **JRE** (not JDK), **Windows x64**, **Version 8 or higher**
- Extract the downloaded archive
- Copy the extracted JRE folder to: `assets/bundled/jre/`
- Verify the structure: `assets/bundled/jre/bin/java.exe` should exist

### 2. Apache FOP

Download Apache FOP 2.11 binary distribution from [Apache FOP Downloads](https://xmlgraphics.apache.org/fop/download.html):
- Download the binary distribution (not source)
- Extract the downloaded archive
- Copy the contents of `fop-2.11/fop/` to: `assets/bundled/fop/`
- Verify the structure:
  - `assets/bundled/fop/build/fop-2.11.jar`
  - `assets/bundled/fop/lib/` (containing dependency JARs)

### 3. A JDK, to build FopServer

The app talks to FOP through a small Java server, `assets/bundled/fop/server/FopServer.java`, which has to be compiled once (see Setup). That needs a JDK 8 or newer (the JRE above has no compiler), found through `JAVA_HOME`, `FOP_JAVA_HOME` or `javac` on `PATH`. The server is always compiled for Java 8, so it runs on the bundled JRE whichever JDK compiles it.

## Setup

1. **Clone the repository:**
   ```bash
   git clone <repository-url>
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

1. **Create/Open Workspace** - Click "New PDF Workspace" or open an existing folder
2. **Edit Files** - Open files from the file explorer, edit with Monaco editor
3. **Select Main Files** - Choose XML and XSL files from toolbar dropdowns
4. **Generate PDF** - Click "Generate PDF" or enable auto-generate on save
5. **File Operations** - Right-click in explorer to create/rename/delete files and folders

### FOP configuration (fonts, PDF/A, ...)

If the workspace folder contains a `fop.xconf`, FOP uses it for every PDF generated in that workspace. Use it to register custom fonts, produce PDF/A or PDF/UA, or set the target resolution. See the [FOP configuration reference](https://xmlgraphics.apache.org/fop/2.11/configuration.html). New workspaces get a commented example that shows how to register a font folder. To edit it in the app, use **File > Open FOP Configuration**, which writes the example first if the workspace has no configuration yet.

- Relative paths in `fop.xconf` (`<base>`, `<font-base>`, `<hyphenation-base>`, font `<directory>`, `embed-url` and the renderer's `<output-profile>` ICC profile) resolve against the folder that contains `fop.xconf`.
- Relative paths in the FO, such as `fo:external-graphic` images, still resolve against the `xsl/` folder, unless `fop.xconf` sets `<base>`.
- Changes to `fop.xconf` apply on the next generation, without restarting the app. With auto-generate on, saving it (in the app or elsewhere) regenerates the PDF.
- To use a configuration file somewhere else, set `fopConfigFile` in the workspace's `.fop-editor-workspace.json`. The path can be relative to the workspace or absolute, for example `"fopConfigFile": "config/print.xconf"`.

## Project Structure

```
fop-live-editor/
├── assets/bundled/        # Bundled JRE + FOP (not in git)
├── examples/              # Sample XML/XSL files (copied to new workspaces)
├── src/
│   ├── main/              # Electron main process + FopServer.java
│   └── renderer/          # React UI with Monaco editor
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
- **Persistent FOP Server** - Custom Java server for fast PDF generation
- **Eclipse Temurin JRE 8+** - Bundled Java runtime

## Building for Production

To create a distributable package:

```bash
npm run package
```

This will create an installer in the `release/` folder.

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

Tests that need a real FOP (8 integration tests and 2 E2E tests) use the bundled setup in `assets/bundled/` (see setup above) and are skipped if it is missing. Override with `FOP_DIR`, `GSON_JAR` and `FOP_JAVA_HOME`/`JAVA_HOME`. They also need a JDK with `javac` (via `JAVA_HOME` or `FOP_JAVA_HOME`) to compile `FopServer.java`; the bundled JRE has no compiler.

To run every layer with nothing skipped: `.\tests\run-all.ps1 -JavaHome <JDK dir>` (fails early if FOP, gson or a JDK is missing).

