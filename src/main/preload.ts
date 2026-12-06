import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  // True when running under the E2E tests (set by tests/helpers/electronApp.ts)
  isE2E: process.env.FOP_EDITOR_E2E === '1',
  ping: () => ipcRenderer.invoke('ping'),
  selectFolder: () => ipcRenderer.invoke('select-folder'),
  getFiles: (folderPath: string, extension: string) => ipcRenderer.invoke('get-files', folderPath, extension),
  readFile: (filePath: string) => ipcRenderer.invoke('read-file', filePath),
  saveFile: (filePath: string, content: string) => ipcRenderer.invoke('save-file', filePath, content),
  createWorkspace: (parentFolder: string, workspaceName: string) => ipcRenderer.invoke('create-workspace', parentFolder, workspaceName),
  openFolderAsWorkspace: (folderPath: string) => ipcRenderer.invoke('open-folder-as-workspace', folderPath),
  scanWorkspaceFiles: (workspacePath: string) => ipcRenderer.invoke('scan-workspace-files', workspacePath),
  loadWorkspaceSettings: (workspacePath: string) => ipcRenderer.invoke('load-workspace-settings', workspacePath),
  saveWorkspaceSettings: (workspacePath: string, settings: any) => ipcRenderer.invoke('save-workspace-settings', workspacePath, settings),
  createFile: (workspacePath: string, folderName: string, fileName: string) => ipcRenderer.invoke('create-file', workspacePath, folderName, fileName),
  copyFile: (workspacePath: string, sourceRelativePath: string, destFolderRelativePath: string) => ipcRenderer.invoke('copy-file', workspacePath, sourceRelativePath, destFolderRelativePath),
  moveFile: (workspacePath: string, sourceRelativePath: string, destFolderRelativePath: string) => ipcRenderer.invoke('move-file', workspacePath, sourceRelativePath, destFolderRelativePath),
  createFolder: (workspacePath: string, parentFolderPath: string, folderName: string) => ipcRenderer.invoke('create-folder', workspacePath, parentFolderPath, folderName),
  deleteFolder: (workspacePath: string, folderPath: string) => ipcRenderer.invoke('delete-folder', workspacePath, folderPath),
  renameFolder: (workspacePath: string, oldFolderPath: string, newFolderName: string) => ipcRenderer.invoke('rename-folder', workspacePath, oldFolderPath, newFolderName),
  renameFile: (workspacePath: string, oldRelativePath: string, newFileName: string) => ipcRenderer.invoke('rename-file', workspacePath, oldRelativePath, newFileName),
  deleteFile: (workspacePath: string, filePath: string) => ipcRenderer.invoke('delete-file', workspacePath, filePath),
  searchWorkspace: (workspacePath: string, searchQuery: string, options: { caseSensitive: boolean; useRegex: boolean }) => ipcRenderer.invoke('search-workspace', workspacePath, searchQuery, options),
  generatePdf: (workspacePath: string, xmlPath: string, xslPath: string, xslFolder: string) => ipcRenderer.invoke('generate-pdf', workspacePath, xmlPath, xslPath, xslFolder),
  cancelGeneration: (workspacePath: string) => ipcRenderer.invoke('cancel-generation', workspacePath),
  savePdfAs: (workspacePath: string, pdfPath: string, xmlFile: string) => ipcRenderer.invoke('save-pdf-as', workspacePath, pdfPath, xmlFile),
  readPreviewPdf: (pdfPath: string) => ipcRenderer.invoke('read-preview-pdf', pdfPath),
  saveFoAs: (workspacePath: string, foPath: string, xmlFile: string) => ipcRenderer.invoke('save-fo-as', workspacePath, foPath, xmlFile),
  openPdfExternally: (pdfPath: string, xmlFile: string) => ipcRenderer.invoke('open-pdf-externally', pdfPath, xmlFile),
  onGenerationLog: (callback: (log: string) => void) => {
    const listener = (_event: any, log: string) => callback(log);
    ipcRenderer.on('generation-log', listener);
    return () => ipcRenderer.removeListener('generation-log', listener);
  },

  // Update functions
  checkForUpdates: () => ipcRenderer.invoke('check-for-updates'),
  downloadUpdate: () => ipcRenderer.invoke('download-update'),
  quitAndInstall: () => ipcRenderer.invoke('quit-and-install'),
  onUpdateAvailable: (callback: (info: any) => void) => {
    const listener = (_event: any, info: any) => callback(info);
    ipcRenderer.on('update-available', listener);
    return () => ipcRenderer.removeListener('update-available', listener);
  },
  onUpdateDownloaded: (callback: (info: any) => void) => {
    const listener = (_event: any, info: any) => callback(info);
    ipcRenderer.on('update-downloaded', listener);
    return () => ipcRenderer.removeListener('update-downloaded', listener);
  },
  onUpdateProgress: (callback: (progress: any) => void) => {
    const listener = (_event: any, progress: any) => callback(progress);
    ipcRenderer.on('update-progress', listener);
    return () => ipcRenderer.removeListener('update-progress', listener);
  },
  onUpdateError: (callback: (error: string) => void) => {
    const listener = (_event: any, error: string) => callback(error);
    ipcRenderer.on('update-error', listener);
    return () => ipcRenderer.removeListener('update-error', listener);
  },

  // File watcher functions
  startFileWatcher: (workspacePath: string) => ipcRenderer.invoke('start-file-watcher', workspacePath),
  stopFileWatcher: (workspacePath: string) => ipcRenderer.invoke('stop-file-watcher', workspacePath),
  onFileChanged: (callback: (data: { workspacePath: string, filePath: string }) => void) => {
    const listener = (_event: any, data: { workspacePath: string, filePath: string }) => callback(data);
    ipcRenderer.on('file-changed', listener);
    return () => ipcRenderer.removeListener('file-changed', listener);
  },
  onWorkspaceFilesChanged: (callback: (data: { workspacePath: string }) => void) => {
    const listener = (_event: any, data: { workspacePath: string }) => callback(data);
    ipcRenderer.on('workspace-files-changed', listener);
    return () => ipcRenderer.removeListener('workspace-files-changed', listener);
  },

  // Global settings functions
  getGlobalSettings: () => ipcRenderer.invoke('get-global-settings'),
  saveLastOpenedWorkspaces: (workspacePaths: string[]) => ipcRenderer.invoke('save-last-opened-workspaces', workspacePaths),
  addRecentWorkspace: (workspacePath: string) => ipcRenderer.invoke('add-recent-workspace', workspacePath),
  getRecentWorkspaces: () => ipcRenderer.invoke('get-recent-workspaces'),
  onRestoreWorkspaces: (callback: (workspacePaths: string[]) => void) => {
    const listener = (_event: any, workspacePaths: string[]) => callback(workspacePaths);
    ipcRenderer.on('restore-workspaces', listener);
    return () => ipcRenderer.removeListener('restore-workspaces', listener);
  },

  // Delete confirmation preference
  getSkipDeleteConfirm: () => ipcRenderer.invoke('get-skip-delete-confirm'),
  setSkipDeleteConfirm: (value: boolean) => ipcRenderer.invoke('set-skip-delete-confirm', value),

  // FOP Settings functions
  getGenerationSettings: () => ipcRenderer.invoke('get-generation-settings'),
  saveGenerationSettings: (settings: { timeoutSeconds: number; heapMb: number }) => ipcRenderer.invoke('save-generation-settings', settings),
  getFopSettings: () => ipcRenderer.invoke('get-fop-settings'),
  saveFopSettings: (settings: { useBundled: boolean; customFopPath?: string }) => ipcRenderer.invoke('save-fop-settings', settings),
  validateFopDirectory: (fopPath: string) => ipcRenderer.invoke('validate-fop-directory', fopPath),
  selectFopDirectory: () => ipcRenderer.invoke('select-fop-directory'),
  restartApp: () => ipcRenderer.invoke('restart-app'),

  // JRE Settings functions
  getJreSettings: () => ipcRenderer.invoke('get-jre-settings'),
  saveJreSettings: (settings: { useBundled: boolean; customJrePath?: string }) => ipcRenderer.invoke('save-jre-settings', settings),
  validateJreDirectory: (jrePath: string) => ipcRenderer.invoke('validate-jre-directory', jrePath),
  selectJreDirectory: () => ipcRenderer.invoke('select-jre-directory'),

  // Menu event listeners
  onMenuNewWorkspace: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-new-workspace', handler);
    return () => ipcRenderer.removeListener('menu-new-workspace', handler);
  },
  onMenuOpenFolder: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-open-folder', handler);
    return () => ipcRenderer.removeListener('menu-open-folder', handler);
  },
  onMenuOpenFopConfig: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-open-fop-config', handler);
    return () => ipcRenderer.removeListener('menu-open-fop-config', handler);
  },
  openFopConfig: (workspacePath: string) => ipcRenderer.invoke('open-fop-config', workspacePath),
  onMenuChooseFopVersion: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-choose-fop-version', handler);
    return () => ipcRenderer.removeListener('menu-choose-fop-version', handler);
  },
  onMenuSavePdf: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-save-pdf', handler);
    return () => ipcRenderer.removeListener('menu-save-pdf', handler);
  },
  onMenuSaveFo: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-save-fo', handler);
    return () => ipcRenderer.removeListener('menu-save-fo', handler);
  },
  onMenuOpenPdf: (callback: () => void) => {
    const handler = () => callback();
    ipcRenderer.on('menu-open-pdf', handler);
    return () => ipcRenderer.removeListener('menu-open-pdf', handler);
  },

  // Window close: main asks the renderer first (unsaved changes), the renderer answers with respondToAppClose.
  // The acknowledgement tells main a handler is running, so it waits for the answer instead of closing anyway.
  onAppCloseRequested: (callback: () => void) => {
    const handler = () => {
      ipcRenderer.send('app-close-ack');
      callback();
    };
    ipcRenderer.on('app-close-requested', handler);
    return () => ipcRenderer.removeListener('app-close-requested', handler);
  },
  respondToAppClose: (canClose: boolean) => ipcRenderer.send('app-close-response', canClose),
});
