/// <reference types="vite/client" />

import type { Diagnostic, FileTreeItem } from './types';

declare global {
  interface Window {
    electronAPI: {
      isE2E: boolean;
      ping: () => Promise<string>;
      selectFolder: () => Promise<string | null>;
      getFiles: (folderPath: string, extension: string) => Promise<string[]>;
      readFile: (filePath: string) => Promise<string>;
      saveFile: (filePath: string, content: string) => Promise<{ success: boolean }>;
      // Resolves (never rejects) with the outcome; diagnostics holds errors and warnings with their locations.
      // cancelled: stopped by cancelGeneration. superseded: a newer request for the workspace replaced it before it started.
      generatePdf: (workspacePath: string, xmlPath: string, xslPath: string, xslFolder: string) => Promise<
        // foPath: the FO the stylesheet generated (next to the PDF). On failure, only if the stylesheet ran to the end.
        | { success: true; outputPath: string; foPath: string; diagnostics: Diagnostic[] }
        | { success: false; error: string; diagnostics: Diagnostic[]; foPath?: string; cancelled?: boolean; superseded?: boolean }
      >;
      // Stops the workspace's running or waiting generation (restarting the FOP server). Resolves to whether there was one.
      cancelGeneration: (workspacePath: string) => Promise<boolean>;
      // pdfPath is a generated preview; xmlFile (the XML it came from) names the PDF.
      // savePdfAs resolves to null if the user cancelled the save dialog.
      savePdfAs: (workspacePath: string, pdfPath: string, xmlFile: string) => Promise<{ filePath: string } | null>;
      // The bytes of a generated preview PDF, for the viewer. Only accepts this app instance's previews.
      readPreviewPdf: (pdfPath: string) => Promise<Uint8Array>;
      // Same as savePdfAs for a generated FO file (a generate result's foPath)
      saveFoAs: (workspacePath: string, foPath: string, xmlFile: string) => Promise<{ filePath: string } | null>;
      openPdfExternally: (pdfPath: string, xmlFile: string) => Promise<{ filePath: string }>;
      onGenerationLog: (callback: (log: string) => void) => (() => void);

      // Workspace functions
      createWorkspace: (folderPath: string, workspaceName: string) => Promise<{
        success: boolean;
        workspacePath: string;
        message?: string;
      }>;
      openFolderAsWorkspace: (folderPath: string) => Promise<{
        success: boolean;
        workspacePath: string;
        workspaceName: string;
      }>;
      scanWorkspaceFiles: (workspacePath: string) => Promise<{
        xml: FileTreeItem[];
        xsl: FileTreeItem[];
      }>;
    loadWorkspaceSettings: (workspacePath: string) => Promise<{
      workspaceName: string;
      selectedXmlFile: string;
      selectedXslFile: string;
      autoGenerate: boolean;
      openFiles: string[];
      // Set by hand: FOP configuration file, relative to the workspace or absolute (default: fop.xconf)
      fopConfigFile?: string;
    }>;
    saveWorkspaceSettings: (workspacePath: string, settings: any) => Promise<{
      success: boolean;
    }>;
    createFile: (workspacePath: string, folderName: string, fileName: string) => Promise<{
      success: boolean;
      filePath: string;
    }>;
    copyFile: (workspacePath: string, sourceRelativePath: string, destFolderRelativePath: string) => Promise<{
      success: boolean;
      newPath: string;
    }>;
    moveFile: (workspacePath: string, sourceRelativePath: string, destFolderRelativePath: string) => Promise<{
      success: boolean;
      oldPath: string;
      newPath: string;
    }>;
    renameFile: (workspacePath: string, oldRelativePath: string, newFileName: string) => Promise<{
      success: boolean;
      oldPath: string;
      newPath: string;
    }>;
    deleteFile: (workspacePath: string, filePath: string) => Promise<{
      success: boolean;
      deletedPath: string;
    }>;
    createFolder: (workspacePath: string, parentPath: string, folderName: string) => Promise<{
      success: boolean;
      folderPath: string;
    }>;
    deleteFolder: (workspacePath: string, folderPath: string) => Promise<{
      success: boolean;
      deletedPath: string;
    }>;
    renameFolder: (workspacePath: string, oldFolderPath: string, newFolderName: string) => Promise<{
      success: boolean;
      oldPath: string;
      newPath: string;
    }>;
    searchWorkspace: (workspacePath: string, searchQuery: string, options: { caseSensitive: boolean; useRegex: boolean }) => Promise<{
      success: boolean;
      results: Array<{
        file: string;
        matches: Array<{
          line: number;
          column: number;
          text: string;
          matchText: string;
        }>;
      }>;
    }>;

    // Update functions
    checkForUpdates?: () => Promise<{ available: boolean; updateInfo?: any; message?: string; error?: string }>;
    downloadUpdate?: () => Promise<{ success: boolean; error?: string; message?: string }>;
    quitAndInstall?: () => void;
    onUpdateAvailable?: (callback: (info: any) => void) => (() => void);
    onUpdateDownloaded?: (callback: (info: any) => void) => (() => void);
    onUpdateProgress?: (callback: (progress: any) => void) => (() => void);
    onUpdateError?: (callback: (error: string) => void) => (() => void);

    // File watcher functions
    startFileWatcher: (workspacePath: string) => Promise<{ success: boolean; error?: string }>;
    stopFileWatcher: (workspacePath: string) => Promise<{ success: boolean; error?: string }>;
    onFileChanged: (callback: (data: { workspacePath: string, filePath: string }) => void) => (() => void);
    onWorkspaceFilesChanged: (callback: (data: { workspacePath: string }) => void) => (() => void);

    // Global settings functions
    getGlobalSettings: () => Promise<{ lastOpenedWorkspaces: string[]; recentWorkspaces: string[] }>;
    saveLastOpenedWorkspaces: (workspacePaths: string[]) => Promise<{ success: boolean }>;
    addRecentWorkspace: (workspacePath: string) => Promise<{ success: boolean }>;
    getRecentWorkspaces: () => Promise<string[]>;
    onRestoreWorkspaces: (callback: (workspacePaths: string[]) => void) => (() => void);

    // Delete confirmation preference
    getSkipDeleteConfirm: () => Promise<boolean>;
    setSkipDeleteConfirm: (value: boolean) => Promise<{ success: boolean }>;

    // FOP Settings functions
    // Apply without an app restart. Saving clamps values to their range and resolves to what was stored.
    getGenerationSettings: () => Promise<{ timeoutSeconds: number; heapMb: number }>;
    saveGenerationSettings: (settings: { timeoutSeconds: number; heapMb: number }) => Promise<{ timeoutSeconds: number; heapMb: number }>;
    getFopSettings: () => Promise<{ useBundled: boolean; customFopPath: string | null }>;
    saveFopSettings: (settings: { useBundled: boolean; customFopPath?: string }) => Promise<{ success: boolean; error?: string }>;
    validateFopDirectory: (fopPath: string) => Promise<{ valid: boolean; error?: string; fopJar?: string }>;
    selectFopDirectory: () => Promise<{ path: string; validation: { valid: boolean; error?: string; fopJar?: string } } | null>;
    restartApp: () => Promise<{ success: boolean; error?: string }>;

    // JRE Settings functions
    getJreSettings: () => Promise<{ useBundled: boolean; customJrePath: string | null }>;
    saveJreSettings: (settings: { useBundled: boolean; customJrePath?: string }) => Promise<{ success: boolean; error?: string }>;
    validateJreDirectory: (jrePath: string) => Promise<{ valid: boolean; error?: string }>;
    selectJreDirectory: () => Promise<{ path: string; validation: { valid: boolean; error?: string } } | null>;

    // Menu event listeners
    onMenuNewWorkspace: (callback: () => void) => (() => void);
    onMenuOpenFolder: (callback: () => void) => (() => void);
    onMenuChooseFopVersion: (callback: () => void) => (() => void);
    onMenuSavePdf: (callback: () => void) => (() => void);
    onMenuSaveFo: (callback: () => void) => (() => void);
    onMenuOpenPdf: (callback: () => void) => (() => void);
    onMenuOpenFopConfig: (callback: () => void) => (() => void);
    /** The workspace's FOP configuration file; writes the commented example to the root if there is none */
    openFopConfig: (workspacePath: string) => Promise<{ filePath: string; created: boolean }>;

    // Window close (see preload.ts)
    onAppCloseRequested: (callback: () => void) => (() => void);
    respondToAppClose: (canClose: boolean) => void;
  };
  electron: {
    ipcRenderer: {
      on: (channel: string, func: (...args: any[]) => void) => void;
      removeListener: (channel: string, func: (...args: any[]) => void) => void;
    };
  };
}
}

export {};