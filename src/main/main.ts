import { app, BrowserWindow, ipcMain, dialog, Menu, shell, OpenDialogOptions, SaveDialogOptions } from 'electron';
import path from 'path';
import fs from 'fs';
import { autoUpdater } from 'electron-updater';
import chokidar from 'chokidar';
import Store from 'electron-store';
import * as ops from './workspaceOps';
import * as pdfOutput from './pdfOutput';
import * as pdfExport from './pdfExport';
import { FopServerClient, GenerateOutcome } from './fopServer';
import * as generationSettings from './generationSettings';
import { decodeXml, encodeXml } from './xmlEncoding';

const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;

// Test seams: E2E tests run the built renderer (no Vite dev server) with an isolated settings directory.
const isE2E = process.env.FOP_EDITOR_E2E === '1';
if (process.env.FOP_EDITOR_USER_DATA) {
  app.setPath('userData', process.env.FOP_EDITOR_USER_DATA);
}

let mainWindow: BrowserWindow | null = null;

// Global settings store
const store = new Store({
  defaults: {
    lastOpenedWorkspaces: [],
    recentWorkspaces: [],
    maxRecentWorkspaces: 10,
    skipDeleteConfirm: false,
    // Last Save PDF As folder per workspace (see pdfExport.workspaceKey)
    pdfExportFolders: {} as Record<string, string>,
    // Where each folder picker opens next (see pickFolder)
    lastPickedFolders: {} as Record<string, string>,
    fopConfig: {
      useBundled: true,
      customFopPath: null
    },
    jreConfig: {
      useBundled: true,
      customJrePath: null
    },
    // Timeout per generation and the FOP server's heap (see generationSettings.ts)
    generation: generationSettings.DEFAULTS
  }
});

// Track file watchers per workspace
const workspaceWatchers: Map<string, { watcher: chokidar.FSWatcher, configWatcher?: chokidar.FSWatcher, debounceTimer: NodeJS.Timeout | null }> = new Map();

// Window close handshake with the renderer (see the 'close' handler in createWindow)
const CLOSE_ACK_TIMEOUT_MS = 5000;
let allowWindowClose = false;
let closeRequestPending = false;
let closeAckTimer: NodeJS.Timeout | null = null;

function forceCloseWindow() {
  allowWindowClose = true;
  closeRequestPending = false;
  mainWindow?.close();
}

// The renderer received the close request; it answers once the user has decided
ipcMain.on('app-close-ack', () => {
  if (closeAckTimer) {
    clearTimeout(closeAckTimer);
    closeAckTimer = null;
  }
});

ipcMain.on('app-close-response', (_event, canClose: boolean) => {
  if (closeAckTimer) {
    clearTimeout(closeAckTimer);
    closeAckTimer = null;
  }
  closeRequestPending = false;
  if (canClose) forceCloseWindow();
});

const isExternalLink = (url: string) => /^(https?|mailto):/i.test(url);

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    backgroundColor: '#1e1e1e',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true,
      webSecurity: false, // Allow file:// protocol access for PDF streaming
    },
  });

  if (isDev && !isE2E) {
    mainWindow.loadURL('http://localhost:5173').catch(err => {
      console.error('Failed to load URL:', err);
    });
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // The window only ever shows the app. Web and mail links (from the PDF preview) open in the
  // default browser or mail program; any other new window or navigation is refused, so no other page
  // can run with the preload's electronAPI.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalLink(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const current = mainWindow?.webContents.getURL() ?? '';
    if (url.split('#')[0] === current.split('#')[0]) return; // The same page, e.g. a reload in development
    event.preventDefault();
    if (isExternalLink(url)) void shell.openExternal(url);
  });

  // Log any errors
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription) => {
    console.error('Failed to load:', errorCode, errorDescription);
  });

  // Ask the renderer before closing, so it can offer to save unsaved files (also covers Ctrl+Q:
  // app.quit() closes the window first, and preventing that cancels the quit)
  mainWindow.on('close', (event) => {
    if (allowWindowClose || !mainWindow) return;
    const contents = mainWindow.webContents;
    if (contents.isDestroyed() || contents.isCrashed()) return;

    event.preventDefault();
    if (closeRequestPending) return; // Already asked; waiting for the answer
    closeRequestPending = true;
    contents.send('app-close-requested');
    // If nothing acknowledges the request (renderer hung or not loaded), close anyway instead of
    // leaving a window that can't be closed
    closeAckTimer = setTimeout(() => {
      closeAckTimer = null;
      forceCloseWindow();
    }, CLOSE_ACK_TIMEOUT_MS);
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  // Create application menu
  createApplicationMenu();
}

function createApplicationMenu() {
  const template: any[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'New Workspace',
          accelerator: 'CmdOrCtrl+N',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('menu-new-workspace');
            }
          }
        },
        {
          label: 'Open Folder as Workspace',
          accelerator: 'CmdOrCtrl+O',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('menu-open-folder');
            }
          }
        },
        { type: 'separator' },
        {
          label: 'Save PDF As...',
          accelerator: 'CmdOrCtrl+Shift+S',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('menu-save-pdf');
            }
          }
        },
        {
          label: 'Save FO As...',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('menu-save-fo');
            }
          }
        },
        {
          label: 'Open PDF in Default Viewer',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('menu-open-pdf');
            }
          }
        },
        { type: 'separator' },
        {
          label: 'Choose FOP version',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('menu-choose-fop-version');
            }
          }
        },
        {
          label: 'Open FOP Configuration',
          click: () => {
            if (mainWindow) {
              mainWindow.webContents.send('menu-open-fop-config');
            }
          }
        },
        { type: 'separator' },
        {
          label: 'Exit',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            app.quit();
          }
        }
      ]
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' }
      ]
    },
    {
      label: 'View',
      submenu: [
        // Reloading drops unsaved edits without asking, so only development has it
        ...(isDev && !isE2E ? [{ role: 'reload' }, { role: 'forceReload' }] : []),
        { role: 'toggleDevTools' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' }
      ]
    }
  ];

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}

app.whenReady().then(() => {
  // Preview PDFs of instances that have exited are no longer shown anywhere
  pdfOutput.clearStaleOutputs(app.getPath('userData'));

  createWindow();

  // Start FOP server on app startup; a missing FOP/JRE must not break the rest of the app
  try {
    fopServer.start();
  } catch (error) {
    console.error('Failed to start FOP server:', error);
  }

  // Check for updates
  if (!isE2E) {
    setupAutoUpdater();
  }

  // Restore last opened workspaces
  setTimeout(() => {
    restoreLastOpenedWorkspaces();
  }, 1000);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  fopServer.stop(); // Stop FOP server on app quit
  stopAllWatchers(); // Stop all file watchers
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  fopServer.stop();
  stopAllWatchers();
});

// Restore last opened workspaces from settings
function restoreLastOpenedWorkspaces() {
  const lastOpenedWorkspaces = store.get('lastOpenedWorkspaces', []) as string[];
  
  if (lastOpenedWorkspaces.length > 0 && mainWindow) {
    console.log('Restoring last opened workspaces:', lastOpenedWorkspaces);
    mainWindow.webContents.send('restore-workspaces', lastOpenedWorkspaces);
  }
}

// Stop all file watchers
function stopAllWatchers() {
  console.log('Stopping all file watchers...');
  workspaceWatchers.forEach((watcherData) => {
    if (watcherData.debounceTimer) {
      clearTimeout(watcherData.debounceTimer);
    }
    watcherData.watcher.close();
    watcherData.configWatcher?.close();
  });
  workspaceWatchers.clear();
}

// FOP Server Management (see fopServer.ts)
function getGenerationSettings(): generationSettings.GenerationSettings {
  return generationSettings.normalize(store.get('generation'));
}

function fopServerLaunch() {
  const paths = getFopPaths();
  const serverDir = paths.serverDir;
  const jarsIn = (dir: string) => fs.readdirSync(dir)
    .filter(file => file.endsWith('.jar'))
    .map(file => path.join(dir, file));
  const allJars = [
    ...jarsIn(path.join(paths.fopDir, 'build')),
    ...jarsIn(path.join(paths.fopDir, 'lib')),
    path.join(serverDir, 'gson-2.10.1.jar')
  ];
  const classpath = allJars.join(path.delimiter) + path.delimiter + serverDir;
  const { heapMb } = getGenerationSettings();

  console.log('Java:', paths.javaExe);
  console.log('Working dir:', serverDir);
  return {
    javaExe: paths.javaExe,
    cwd: serverDir,
    args: [
      '-Xms128m',
      `-Xmx${heapMb}m`,
      '-XX:+UseG1GC',
      '-XX:MaxGCPauseMillis=50',
      '-Djavax.xml.accessExternalStylesheet=all',
      '-Djavax.xml.accessExternalSchema=all',
      '-Djavax.xml.accessExternalDTD=all',
      '-Dfop.fontcache=temp',
      '-cp',
      classpath,
      'FopServer'
    ]
  };
}

const fopServer = new FopServerClient({
  launch: fopServerLaunch,
  timeoutMs: () => getGenerationSettings().timeoutSeconds * 1000,
  log: message => console.log(message),
});

// Helper: Get bundled resource paths
function getFopPaths() {
  const fopConfig = store.get('fopConfig') as any;
  const jreConfig = store.get('jreConfig') as any;
  
  // Always get bundled resources path for server components
  let bundledResourcesPath: string;
  if (process.env.FOP_EDITOR_BUNDLED_DIR) {
    bundledResourcesPath = process.env.FOP_EDITOR_BUNDLED_DIR;
  } else if (isDev) {
    bundledResourcesPath = path.join(app.getAppPath(), 'assets/bundled');
  } else {
    bundledResourcesPath = path.join(process.resourcesPath, 'bundled');
  }

  const javaExe = (!jreConfig.useBundled && jreConfig.customJrePath)
    ? path.join(jreConfig.customJrePath, 'bin/java.exe')
    : path.join(bundledResourcesPath, 'jre/bin/java.exe');
  
  if (!fopConfig.useBundled && fopConfig.customFopPath) {
    // Use custom FOP installation with (possibly custom) Java and bundled server
    return {
      javaExe,
      fopDir: fopConfig.customFopPath,
      serverDir: path.join(bundledResourcesPath, 'fop/server'), // Always use bundled server
    };
  }
  
  // Use bundled FOP installation
  return {
    javaExe,
    fopDir: path.join(bundledResourcesPath, 'fop'),
    serverDir: path.join(bundledResourcesPath, 'fop/server'),
  };
}

// IPC handlers
ipcMain.handle('ping', () => 'pong');

// Shows a folder picker that opens where the last folder was picked. Without a defaultPath, Electron
// opens it in Downloads each time. Resolves to null if the dialog was cancelled.
async function pickFolder(kind: 'workspace' | 'fop' | 'jre', title?: string): Promise<string | null> {
  const lastFolders = store.get('lastPickedFolders', {}) as Record<string, string>;
  const lastFolder = lastFolders[kind];
  const options: OpenDialogOptions = { properties: ['openDirectory'] };
  if (title) options.title = title;
  if (lastFolder && fs.existsSync(lastFolder)) options.defaultPath = lastFolder;

  const result = await dialog.showOpenDialog(options);
  if (result.canceled || result.filePaths.length === 0) return null;

  const picked = result.filePaths[0];
  // The parent, so that the picked folder and the ones next to it are listed
  store.set('lastPickedFolders', { ...lastFolders, [kind]: path.dirname(picked) });
  return picked;
}

// Folder selection
ipcMain.handle('select-folder', () => pickFolder('workspace'));

// Get files from directory (recursively)
ipcMain.handle('get-files', async (_event, folderPath: string, extension: string) => {
  try {
    return ops.getFilesRecursive(folderPath, extension);
  } catch (error) {
    console.error('Error reading directory:', error);
    return [];
  }
});

// Read file content
ipcMain.handle('read-file', async (_event, filePath: string) => {
  try {
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error('File not found');
    }

    return decodeXml(fs.readFileSync(filePath));
  } catch (error) {
    console.error('Error reading file:', error);
    throw error;
  }
});

// Save file content
ipcMain.handle('save-file', async (_event, filePath: string, content: string) => {
  try {
    if (!filePath) {
      throw new Error('File path is required');
    }

    // Encoded first, so a character that can't be saved leaves the file as it was
    const data = encodeXml(content, fs.existsSync(filePath) ? fs.readFileSync(filePath) : null);
    fs.writeFileSync(filePath, data);
    return { success: true };
  } catch (error) {
    console.error('Error saving file:', error);
    throw error;
  }
});

// Scan workspace files
ipcMain.handle('scan-workspace-files', async (_event, workspacePath: string) => {
  try {
    return ops.scanWorkspaceFiles(workspacePath);
  } catch (error) {
    console.error('Error scanning workspace files:', error);
    return { xml: [], xsl: [] };
  }
});

// Create workspace (in dev mode, example files are copied into the new workspace)
ipcMain.handle('create-workspace', async (_event, parentFolder: string, workspaceName: string) => {
  try {
    return ops.createWorkspace(parentFolder, workspaceName, isDev ? path.join(__dirname, '../examples') : undefined);
  } catch (error: any) {
    console.error('Error in create-workspace:', error);
    throw error;
  }
});

// Open existing folder as workspace
ipcMain.handle('open-folder-as-workspace', async (_event, folderPath: string) => {
  try {
    return ops.openFolderAsWorkspace(folderPath);
  } catch (error: any) {
    console.error('Error in open-folder-as-workspace:', error);
    throw error;
  }
});

// Load workspace settings
ipcMain.handle('load-workspace-settings', async (_event, workspacePath: string) => {
  try {
    return ops.loadWorkspaceSettings(workspacePath);
  } catch (error: any) {
    console.error('Error in load-workspace-settings:', error);
    throw error;
  }
});

// Save workspace settings
ipcMain.handle('save-workspace-settings', async (_event, workspacePath: string, settings: any) => {
  try {
    return ops.saveWorkspaceSettings(workspacePath, settings);
  } catch (error: any) {
    console.error('Error in save-workspace-settings:', error);
    throw error;
  }
});

// Create new file
ipcMain.handle('create-file', async (_event, workspacePath: string, folderName: string, fileName: string) => {
  try {
    return ops.createFile(workspacePath, folderName, fileName);
  } catch (error: any) {
    console.error('Error in create-file:', error);
    throw error;
  }
});

// Copy a file into a destination folder, auto-renaming to avoid overwriting an existing file
ipcMain.handle('copy-file', async (_event, workspacePath: string, sourceRelativePath: string, destFolderRelativePath: string) => {
  try {
    return ops.copyFile(workspacePath, sourceRelativePath, destFolderRelativePath);
  } catch (error: any) {
    console.error('Error in copy-file:', error);
    throw error;
  }
});

// Move a file into a different folder (used by drag-and-drop file organization)
ipcMain.handle('move-file', async (_event, workspacePath: string, sourceRelativePath: string, destFolderRelativePath: string) => {
  try {
    return ops.moveFile(workspacePath, sourceRelativePath, destFolderRelativePath);
  } catch (error: any) {
    console.error('Error in move-file:', error);
    throw error;
  }
});

// Create folder
ipcMain.handle('create-folder', async (_event, workspacePath: string, parentFolderPath: string, folderName: string) => {
  try {
    return ops.createFolder(workspacePath, parentFolderPath, folderName);
  } catch (error: any) {
    console.error('Error in create-folder:', error);
    throw error;
  }
});

// Delete folder
ipcMain.handle('delete-folder', async (_event, workspacePath: string, folderPath: string) => {
  try {
    return ops.deleteFolder(workspacePath, folderPath);
  } catch (error: any) {
    console.error('Error in delete-folder:', error);
    throw error;
  }
});

// Rename folder
ipcMain.handle('rename-folder', async (_event, workspacePath: string, oldFolderPath: string, newFolderName: string) => {
  try {
    return ops.renameFolder(workspacePath, oldFolderPath, newFolderName);
  } catch (error: any) {
    console.error('Error in rename-folder:', error);
    throw error;
  }
});

// Rename file
ipcMain.handle('rename-file', async (_event, workspacePath: string, oldRelativePath: string, newFileName: string) => {
  try {
    return ops.renameFile(workspacePath, oldRelativePath, newFileName);
  } catch (error: any) {
    console.error('Error in rename-file:', error);
    throw error;
  }
});

// Delete file (moved to the recycle bin instead of permanent deletion)
ipcMain.handle('delete-file', async (_event, workspacePath: string, filePath: string) => {
  try {
    return await ops.deleteFile(workspacePath, filePath, fullPath => shell.trashItem(fullPath));
  } catch (error: any) {
    console.error('Error in delete-file:', error);
    throw error;
  }
});

// Search workspace files
ipcMain.handle('search-workspace', async (_event, workspacePath: string, searchQuery: string, options: ops.SearchOptions) => {
  try {
    return ops.searchWorkspace(workspacePath, searchQuery, options);
  } catch (error: any) {
    console.error('Error in search-workspace:', error);
    throw error;
  }
});

// Generate PDF with FOP Server. Resolves (never throws) with success, or with the error and diagnostics.
// Cancelled and superseded generations resolve with that flag set.
ipcMain.handle('generate-pdf', async (_event, workspacePath: string, xmlPath: string, xslPath: string, xslFolder: string) => {
  const log = (text: string) => mainWindow?.webContents.send('generation-log', text);
  // Returned rather than thrown: a thrown error reaches the renderer as its message only
  const failure = (message: string, diagnostics: any[] = [], foPath?: string) => {
    log(`\n✗ Error: ${message}\n`);
    return { success: false, error: message, diagnostics, foPath };
  };

  try {
    // A new file per generation, in a folder per workspace (see pdfOutput.ts)
    const outputPdf = pdfOutput.newOutputPath(pdfOutput.workspaceOutputDir(app.getPath('userData'), workspacePath));
    // The FO the stylesheet generates, which FOP then renders (see FoWriter in FopServer.java)
    const foPath = pdfOutput.foPathFor(outputPdf);

    // Validate input files exist
    if (!fs.existsSync(xmlPath)) {
      throw new Error(`XML file not found: ${xmlPath}`);
    }
    if (!fs.existsSync(xslPath)) {
      throw new Error(`XSL file not found: ${xslPath}`);
    }

    // The workspace's fop.xconf (or the file set in its settings), if any
    const configPath = ops.resolveFopConfig(workspacePath);

    log(`Starting FOP generation...\n`);
    log(`XML: ${xmlPath}\n`);
    log(`XSL: ${xslPath}\n`);
    log(`FOP config: ${configPath ?? '(none, FOP defaults)'}\n`);
    log(`Output: ${outputPdf}\n`);
    log(`Working dir: ${xslFolder}\n\n`);
    if (!fopServer.isRunning()) {
      log('FOP server is starting up, please wait...\n');
    }

    const outcome: GenerateOutcome = await fopServer.generate(pdfExport.workspaceKey(workspacePath), {
      action: 'generate',
      xmlPath,
      xslPath,
      outputPath: outputPdf,
      foPath,
      workingDir: xslFolder,
      configPath
    });

    switch (outcome.kind) {
      case 'superseded':
        // The renderer ignores this result, because it made a newer request (and cleared the log for it)
        return { success: false, superseded: true, error: 'Replaced by a newer generation', diagnostics: [] };
      case 'cancelled':
        log('\n✗ Cancelled.\n');
        return { success: false, cancelled: true, error: 'Cancelled', diagnostics: [] };
      case 'timeout':
        return failure(`Generation timed out after ${outcome.seconds} s, so the FOP server was restarted. ` +
          'A stylesheet that loops without end, or a very large document, can cause this. You can change the timeout in Settings.');
      case 'outOfMemory':
        return failure(`FOP ran out of memory (limit ${getGenerationSettings().heapMb} MB), so the FOP server was restarted. ` +
          'You can raise the memory limit in Settings.');
      case 'serverFailed':
        return failure(outcome.message);
    }

    const response = outcome.response;
    const diagnostics = response.diagnostics ?? [];
    if (response.status !== 'success') {
      // The FO is only there if the stylesheet ran to the end; then it shows what FOP didn't like
      return failure(response.message || 'Unknown error', diagnostics, response.foPath ? foPath : undefined);
    }

    log(`\n✓ ${response.message}\n`);
    const warnings = diagnostics.filter((d: any) => d.severity === 'warning').length;
    if (warnings > 0) {
      log(`⚠ ${warnings} warning${warnings === 1 ? '' : 's'}\n`);
    }

    pdfOutput.removeOlderOutputs(outputPdf);

    // Return file path instead of buffer - let renderer stream it
    return {
      success: true,
      outputPath: outputPdf,
      foPath,
      diagnostics
    };
  } catch (error: any) {
    return failure(error.message);
  }
});

// Cancels the workspace's running or waiting generation. Resolves to whether there was one.
ipcMain.handle('cancel-generation', async (_event, workspacePath: string) => {
  return fopServer.cancel(pdfExport.workspaceKey(workspacePath));
});

// Save a generated preview PDF, or the FO it was rendered from, to a location the user picks.
// Resolves to null if the dialog was cancelled. Only files in this instance's preview folder are accepted.
async function savePreviewAs(kind: 'pdf' | 'fo', workspacePath: string, previewPath: string, xmlFile: string) {
  const userData = app.getPath('userData');
  const isPreview = kind === 'pdf' ? pdfExport.isPreviewPdf(userData, previewPath) : pdfExport.isPreviewFo(userData, previewPath);
  if (!isPreview) {
    throw new Error(kind === 'pdf'
      ? 'The preview PDF no longer exists. Generate the PDF again.'
      : 'The generated FO no longer exists. Generate the PDF again.');
  }

  const lastFolders = store.get('pdfExportFolders', {}) as Record<string, string>;
  const options: SaveDialogOptions = {
    title: kind === 'pdf' ? 'Save PDF As' : 'Save FO As',
    defaultPath: path.join(pdfExport.defaultSaveFolder(lastFolders, workspacePath), pdfExport.suggestedPdfName(xmlFile, `.${kind}`)),
    filters: kind === 'pdf'
      ? [{ name: 'PDF files', extensions: ['pdf'] }]
      : [{ name: 'XSL-FO files', extensions: ['fo'] }, { name: 'XML files', extensions: ['xml'] }],
  };
  // A regeneration while the dialog is open deletes the preview, so save from a snapshot of it
  const snapshot = pdfExport.snapshotForSave(userData, previewPath);
  try {
    const result = mainWindow ? await dialog.showSaveDialog(mainWindow, options) : await dialog.showSaveDialog(options);
    if (result.canceled || !result.filePath) return null;

    pdfExport.exportPdf(snapshot, result.filePath);
    store.set('pdfExportFolders', { ...lastFolders, [pdfExport.workspaceKey(workspacePath)]: path.dirname(result.filePath) });
    return { filePath: result.filePath };
  } finally {
    pdfExport.discardSnapshot(snapshot);
  }
}

ipcMain.handle('save-pdf-as', (_event, workspacePath: string, pdfPath: string, xmlFile: string) =>
  savePreviewAs('pdf', workspacePath, pdfPath, xmlFile));

// The bytes of a preview PDF, for the renderer's pdf.js viewer. Only files in this instance's preview folder.
ipcMain.handle('read-preview-pdf', async (_event, pdfPath: string) => {
  if (!pdfExport.isPreviewPdf(app.getPath('userData'), pdfPath)) {
    throw new Error('The preview PDF no longer exists. Generate the PDF again.');
  }
  return fs.promises.readFile(pdfPath);
});

ipcMain.handle('save-fo-as', (_event, workspacePath: string, foPath: string, xmlFile: string) =>
  savePreviewAs('fo', workspacePath, foPath, xmlFile));

// Open a generated preview PDF in the system's PDF viewer. The viewer gets a copy, so regenerating
// (which deletes older previews) never touches the file it has open.
ipcMain.handle('open-pdf-externally', async (_event, pdfPath: string, xmlFile: string) => {
  const userData = app.getPath('userData');
  if (!pdfExport.isPreviewPdf(userData, pdfPath)) {
    throw new Error('The preview PDF no longer exists. Generate the PDF again.');
  }
  const copy = pdfExport.copyForViewer(userData, pdfPath, pdfExport.suggestedPdfName(xmlFile));
  const error = await shell.openPath(copy);
  if (error) throw new Error(error);
  return { filePath: copy };
});

// The workspace's FOP configuration file, for File > Open FOP Configuration. Writes the commented
// example first if the workspace has none.
ipcMain.handle('open-fop-config', async (_event, workspacePath: string) => {
  return ops.ensureFopConfig(workspacePath);
});

// File watcher management
ipcMain.handle('start-file-watcher', async (_event, workspacePath: string) => {
  try {
    // Stop existing watcher if any
    if (workspaceWatchers.has(workspacePath)) {
      const existing = workspaceWatchers.get(workspacePath);
      if (existing) {
        if (existing.debounceTimer) clearTimeout(existing.debounceTimer);
        existing.watcher.close();
        existing.configWatcher?.close();
      }
    }

    const xmlFolder = path.join(workspacePath, 'xml');
    const xslFolder = path.join(workspacePath, 'xsl');

    // Watch both XML and XSL folders
    const watcher = chokidar.watch([xmlFolder, xslFolder], {
      ignored: /(^|[\/\\])\../, // ignore dotfiles
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: {
        stabilityThreshold: 300,
        pollInterval: 100
      }
    });

    const fileDebounceTimers = new Map<string, NodeJS.Timeout>();
    let treeRefreshTimer: NodeJS.Timeout | null = null;

    const handleFileChange = (filePath: string) => {
      console.log('File changed:', filePath);
      
      // Clear existing timer for this specific file
      const existingTimer = fileDebounceTimers.get(filePath);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }

      // Set new debounced generation for this file
      const debounceTimer = setTimeout(() => {
        if (mainWindow) {
          mainWindow.webContents.send('file-changed', { workspacePath, filePath });
        }
        fileDebounceTimers.delete(filePath);
      }, 500); // 500ms debounce

      fileDebounceTimers.set(filePath, debounceTimer);
    };

    // Files/folders added or removed externally should refresh the explorer tree,
    // independent of the PDF-regen debounce used for content changes.
    const handleTreeChange = (changedPath: string) => {
      console.log('File tree changed:', changedPath);

      if (treeRefreshTimer) {
        clearTimeout(treeRefreshTimer);
      }

      treeRefreshTimer = setTimeout(() => {
        if (mainWindow) {
          mainWindow.webContents.send('workspace-files-changed', { workspacePath });
        }
        treeRefreshTimer = null;
      }, 300);
    };

    watcher
      .on('change', handleFileChange)
      .on('add', handleTreeChange)
      .on('unlink', handleTreeChange)
      .on('addDir', handleTreeChange)
      .on('unlinkDir', handleTreeChange)
      .on('error', (error) => console.error('Watcher error:', error));

    // The FOP configuration affects the PDF too: regenerate when it is edited, created or deleted
    const configWatcher = chokidar.watch(ops.fopConfigWatchPaths(workspacePath), {
      persistent: true,
      ignoreInitial: true,
      awaitWriteFinish: { stabilityThreshold: 300, pollInterval: 100 }
    });
    configWatcher
      .on('change', handleFileChange)
      .on('add', handleFileChange)
      .on('unlink', handleFileChange)
      .on('error', (error) => console.error('Config watcher error:', error));

    workspaceWatchers.set(workspacePath, { watcher, configWatcher, debounceTimer: null });
    console.log('File watcher started for:', workspacePath);

    return { success: true };
  } catch (error: any) {
    console.error('Error starting file watcher:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('stop-file-watcher', async (_event, workspacePath: string) => {
  try {
    const watcherData = workspaceWatchers.get(workspacePath);
    if (watcherData) {
      if (watcherData.debounceTimer) {
        clearTimeout(watcherData.debounceTimer);
      }
      watcherData.watcher.close();
      watcherData.configWatcher?.close();
      workspaceWatchers.delete(workspacePath);
      console.log('File watcher stopped for:', workspacePath);
    }
    return { success: true };
  } catch (error: any) {
    console.error('Error stopping file watcher:', error);
    return { success: false, error: error.message };
  }
});

// Global settings management
ipcMain.handle('get-global-settings', async () => {
  return {
    lastOpenedWorkspaces: store.get('lastOpenedWorkspaces', []),
    recentWorkspaces: store.get('recentWorkspaces', [])
  };
});

ipcMain.handle('save-last-opened-workspaces', async (_event, workspacePaths: string[]) => {
  store.set('lastOpenedWorkspaces', workspacePaths);
  return { success: true };
});

ipcMain.handle('add-recent-workspace', async (_event, workspacePath: string) => {
  const recentWorkspaces = store.get('recentWorkspaces', []) as string[];
  const maxRecent = store.get('maxRecentWorkspaces', 10) as number;

  // Remove if already exists
  const filtered = recentWorkspaces.filter(p => p !== workspacePath);
  
  // Add to beginning
  filtered.unshift(workspacePath);
  
  // Limit to max
  const limited = filtered.slice(0, maxRecent);
  
  store.set('recentWorkspaces', limited);
  return { success: true };
});

ipcMain.handle('get-recent-workspaces', async () => {
  const recentWorkspaces = store.get('recentWorkspaces', []) as string[];
  
  // Filter out workspaces that no longer exist
  const existing = recentWorkspaces.filter(workspacePath => {
    const configPath = path.join(workspacePath, '.fop-editor-workspace.json');
    return fs.existsSync(configPath);
  });
  
  // Update store if any were filtered out
  if (existing.length !== recentWorkspaces.length) {
    store.set('recentWorkspaces', existing);
  }
  
  return existing;
});

// Delete confirmation preference ("don't ask me again")
ipcMain.handle('get-skip-delete-confirm', async () => {
  return store.get('skipDeleteConfirm', false);
});

ipcMain.handle('set-skip-delete-confirm', async (_event, value: boolean) => {
  store.set('skipDeleteConfirm', value);
  return { success: true };
});

// FOP Settings handlers
ipcMain.handle('get-generation-settings', async () => getGenerationSettings());

// Takes effect without an app restart: the timeout on the next generation, the heap size by restarting the
// FOP server once it isn't generating
ipcMain.handle('save-generation-settings', async (_event, settings: generationSettings.GenerationSettings) => {
  const previous = getGenerationSettings();
  const next = generationSettings.normalize(settings);
  store.set('generation', next);
  if (next.heapMb !== previous.heapMb) {
    fopServer.restartWhenFree();
  }
  return next;
});

ipcMain.handle('get-fop-settings', async () => {
  const fopConfig = store.get('fopConfig') as any;
  return {
    useBundled: fopConfig.useBundled ?? true,
    customFopPath: fopConfig.customFopPath ?? null
  };
});

ipcMain.handle('save-fop-settings', async (_event, settings: { useBundled: boolean; customFopPath?: string }) => {
  try {
    store.set('fopConfig', settings);
    return { success: true };
  } catch (error) {
    console.error('Error saving FOP settings:', error);
    return { success: false, error: 'Failed to save settings' };
  }
});

ipcMain.handle('validate-fop-directory', async (_event, fopPath: string) => {
  return await validateFopDirectory(fopPath);
});

const validateFopDirectory = async (fopPath: string) => ops.validateFopDirectory(fopPath);

ipcMain.handle('select-fop-directory', async () => {
  const selectedPath = await pickFolder('fop', 'Select FOP Directory');
  if (!selectedPath) return null;
  
  // Validate the selected directory
  const validation = await validateFopDirectory(selectedPath);
  
  return {
    path: selectedPath,
    validation: validation
  };
});

// JRE Settings handlers
ipcMain.handle('get-jre-settings', async () => {
  const jreConfig = store.get('jreConfig') as any;
  return {
    useBundled: jreConfig.useBundled ?? true,
    customJrePath: jreConfig.customJrePath ?? null
  };
});

ipcMain.handle('save-jre-settings', async (_event, settings: { useBundled: boolean; customJrePath?: string }) => {
  try {
    store.set('jreConfig', settings);
    return { success: true };
  } catch (error) {
    console.error('Error saving JRE settings:', error);
    return { success: false, error: 'Failed to save settings' };
  }
});

ipcMain.handle('validate-jre-directory', async (_event, jrePath: string) => {
  return await validateJreDirectory(jrePath);
});

const validateJreDirectory = async (jrePath: string) => ops.validateJreDirectory(jrePath);

ipcMain.handle('select-jre-directory', async () => {
  const selectedPath = await pickFolder('jre', 'Select JRE Directory');
  if (!selectedPath) return null;
  const validation = await validateJreDirectory(selectedPath);

  return {
    path: selectedPath,
    validation: validation
  };
});

ipcMain.handle('restart-app', async () => {
  try {
    console.log('Restarting application...');
    // The renderer already asked about unsaved changes before calling this
    allowWindowClose = true;
    
    // Stop FOP server and cleanup
    fopServer.stop();
    stopAllWatchers();
    
    // In development mode, just quit and let the dev server restart
    if (isDev) {
      app.quit();
      return { success: true };
    }
    
    // For production, use proper relaunch
    app.relaunch();
    app.quit();
    
    return { success: true };
  } catch (error) {
    // The app keeps running, so closing the window must ask about unsaved changes again
    allowWindowClose = false;
    console.error('Error restarting application:', error);
    return { success: false, error: 'Failed to restart application' };
  }
});

// Auto-updater setup
function setupAutoUpdater() {
  // Enable console logging for debugging
  autoUpdater.logger = console;

  // TEMPORARILY: Allow pre-releases for testing (both dev and production)
  // TODO: Change to `autoUpdater.allowPrerelease = isDev;` after stable release
  autoUpdater.allowPrerelease = true;

  // Disable auto-download - user chooses when to download
  autoUpdater.autoDownload = false;

  // Event: Checking for updates
  autoUpdater.on('checking-for-update', () => {
    console.log('🔍 Checking for updates...');
    console.log('Pre-release mode:', autoUpdater.allowPrerelease ? 'enabled' : 'disabled');
    console.log('Current version:', app.getVersion());
    console.log('Is dev:', isDev);
    console.log('Is packaged:', app.isPackaged);
  });

  // Event: Update not available
  autoUpdater.on('update-not-available', (info) => {
    console.log('✓ No updates available. Current version:', info.version);
  });

  // Check for updates silently on startup
  autoUpdater.checkForUpdates().catch(err => {
    console.log('❌ Update check failed:', err.message);
  });

  // When update is available, notify renderer
  autoUpdater.on('update-available', (info) => {
    console.log('Update available:', info.version);
    if (mainWindow) {
      mainWindow.webContents.send('update-available', {
        version: info.version,
        releaseDate: info.releaseDate,
        releaseNotes: info.releaseNotes
      });
    }
  });

  // When update is downloaded, notify renderer
  autoUpdater.on('update-downloaded', (info) => {
    console.log('Update downloaded:', info.version);
    if (mainWindow) {
      mainWindow.webContents.send('update-downloaded', {
        version: info.version
      });
    }
  });

  // Error handling
  autoUpdater.on('error', (err) => {
    console.error('Update error:', err);
    if (mainWindow) {
      mainWindow.webContents.send('update-error', err.message);
    }
  });

  // Download progress
  autoUpdater.on('download-progress', (progress) => {
    console.log(`Download progress: ${Math.round(progress.percent)}%`);
    if (mainWindow) {
      mainWindow.webContents.send('update-progress', {
        percent: progress.percent,
        transferred: progress.transferred,
        total: progress.total
      });
    }
  });
}

// IPC handlers for update actions
ipcMain.handle('check-for-updates', async () => {
  if (isDev) {
    return { available: false, message: 'Updates disabled in development' };
  }

  try {
    const result = await autoUpdater.checkForUpdates();
    return { available: true, updateInfo: result?.updateInfo };
  } catch (error: any) {
    return { available: false, error: error.message };
  }
});

ipcMain.handle('download-update', async () => {
  if (isDev) {
    return { success: false, message: 'Updates disabled in development' };
  }

  try {
    await autoUpdater.downloadUpdate();
    return { success: true };
  } catch (error: any) {
    return { success: false, error: error.message };
  }
});

ipcMain.handle('quit-and-install', () => {
  if (!isDev) {
    // The renderer already asked about unsaved changes before calling this
    allowWindowClose = true;
    autoUpdater.quitAndInstall(false, true);
  }
});
