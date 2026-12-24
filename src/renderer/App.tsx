import { useState, useEffect, useRef } from 'react';
import { WorkspaceProvider, useWorkspace } from './context/WorkspaceContext';
import { UpdateBanner } from './components/UpdateBanner';
import { WorkspaceTabBar } from './components/WorkspaceTabBar';
import { WorkspaceForm } from './components/WorkspaceForm';
import { NoWorkspaceView } from './components/NoWorkspaceView';
import { Toolbar } from './components/Toolbar';
import { IconBar } from './components/IconBar';
import { FileExplorer } from './components/FileExplorer';
import { SearchPanel, SearchResult } from './components/SearchPanel';
import { EditorPane, isEditorShowing } from './components/EditorPane';
import { PdfViewer } from './components/PdfViewer';
import { LogPanel } from './components/LogPanel';
import FopSettingsDialog from './components/FopSettingsDialog';
import SettingsDialog from './components/SettingsDialog';
import { ChoiceDialog, ChoiceButton } from './components/ChoiceDialog';
import { useToast } from './context/ToastContext';
import { Workspace, OpenFile, PreviewPdf, GeneratedFo, Diagnostic, newModelId } from './types';
import { isInGeneratedFo, isSameFile, workspaceRelativePath } from './diagnostics';
import './App.css';

/** Absolute Windows path (C:\..., C:/..., \\server\...) rather than a workspace-relative one */
const isAbsolutePath = (p: string) => /^([a-z]:)?[\\/]/i.test(p);

/** The message of an error thrown by an IPC handler, without the prefix Electron adds to it */
const ipcErrorMessage = (error: unknown) =>
  String(error).replace(/^Error: Error invoking remote method '[^']*': (Error: )?/, '');

// Shared empty list, so components that depend on the diagnostics don't re-run for a new [] each render
const NO_DIAGNOSTICS: Diagnostic[] = [];

function AppContent() {
  const { showToast } = useToast();
  const [showSettings, setShowSettings] = useState(false);
  const {
    workspaces,
    setWorkspaces,
    activeWorkspaceId,
    setActiveWorkspaceId,
    activeWorkspace,
    showWorkspaceForm,
    setShowWorkspaceForm,
    showFileExplorer,
    setShowFileExplorer,
    showSearch,
    setShowSearch,
    showFopSettings,
    setShowFopSettings,
    workspaceFiles,
    setWorkspaceFiles,
    openFiles,
    setOpenFiles,
    activeFileIndex,
    setActiveFileIndex,
    editorRef,
    selectedXmlFile,
    setSelectedXmlFile,
    selectedXslFile,
    setSelectedXslFile,
    autoGenerate,
    setAutoGenerate,
    workspacePdfs,
    setWorkspacePdfs,
    logs,
    setLogs,
    showLogs,
    setShowLogs,
    recentWorkspaces,
    setRecentWorkspaces,
    workspacesRef,
    activeWorkspaceIdRef,
    activeWorkspaceRef,
    openFilesRef,
    activeFileIndexRef,
    autoGenerateRef,
    selectedXmlFileRef,
    selectedXslFileRef,
  } = useWorkspace();

  // Track files saved by the app to avoid file watcher remounting the editor
  const recentlySavedPaths = useRef<Set<string>>(new Set());
  // Latest PDF generation started per workspace id. A result from an older one is ignored, so a slow
  // generation that finishes late can't replace a newer preview.
  const latestGenerationRef = useRef<Map<string, number>>(new Map());
  const generationCounterRef = useRef(0);
  // Outcome of the latest PDF generation per workspace id: whether it failed, and its errors and
  // warnings (shown in the Output panel and as markers in the editor)
  const [generationResults, setGenerationResults] = useState<Map<string, { failed: boolean; diagnostics: Diagnostic[] }>>(new Map());
  const activeDiagnostics = (activeWorkspaceId && generationResults.get(activeWorkspaceId)?.diagnostics) || NO_DIAGNOSTICS;
  // The generated FO of each workspace's latest generation, by workspace id (for Save FO As)
  const [workspaceFos, setWorkspaceFos] = useState<Map<string, GeneratedFo>>(new Map());
  const workspaceFosRef = useRef(workspaceFos);
  useEffect(() => { workspaceFosRef.current = workspaceFos; }, [workspaceFos]);
  // Workspace ids whose latest PDF generation is still running or waiting (shows Cancel in the toolbar)
  const [generatingWorkspaces, setGeneratingWorkspaces] = useState<Set<string>>(new Set());
  const setGenerating = (workspaceId: string, generating: boolean) => {
    setGeneratingWorkspaces(prev => {
      if (prev.has(workspaceId) === generating) return prev;
      const next = new Set(prev);
      if (generating) next.add(workspaceId); else next.delete(workspaceId);
      return next;
    });
  };

  // State for updates
  const [updateAvailable, setUpdateAvailable] = useState<boolean>(false);
  const [updateInfo, setUpdateInfo] = useState<any>(null);
  const [updateDownloaded, setUpdateDownloaded] = useState<boolean>(false);
  const [downloadProgress, setDownloadProgress] = useState<number>(0);
  const [isDownloading, setIsDownloading] = useState<boolean>(false);

  // State for search panel (persisted across panel toggles)
  const [searchQuery, setSearchQuery] = useState('');
  const [searchCaseSensitive, setSearchCaseSensitive] = useState(false);
  const [searchUseRegex, setSearchUseRegex] = useState(false);
  const [searchIsSearching, setSearchIsSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchError, setSearchError] = useState('');
  const [searchExpandedFiles, setSearchExpandedFiles] = useState<Set<string>>(new Set());

  // Pending highlight for a search match, applied once its file's editor instance mounts
  const [pendingHighlight, setPendingHighlight] = useState<{ line: number; column?: number; matchLength?: number } | null>(null);

  // PDF panel resize
  const [pdfPanelPct, setPdfPanelPct] = useState(33);
  const [isDragging, setIsDragging] = useState(false);
  const appContentRef = useRef<HTMLDivElement>(null);
  const isResizing = useRef(false);
  const resizeStartX = useRef(0);
  const resizeStartPct = useRef(33);

  // Keep refs up to date
  useEffect(() => { workspacesRef.current = workspaces; }, [workspaces, workspacesRef]);
  useEffect(() => { activeWorkspaceIdRef.current = activeWorkspaceId; }, [activeWorkspaceId, activeWorkspaceIdRef]);
  useEffect(() => { activeWorkspaceRef.current = activeWorkspace; }, [activeWorkspace, activeWorkspaceRef]);
  useEffect(() => { openFilesRef.current = openFiles; }, [openFiles, openFilesRef]);
  useEffect(() => { activeFileIndexRef.current = activeFileIndex; }, [activeFileIndex, activeFileIndexRef]);
  useEffect(() => { autoGenerateRef.current = autoGenerate; }, [autoGenerate, autoGenerateRef]);
  useEffect(() => { selectedXmlFileRef.current = selectedXmlFile; }, [selectedXmlFile, selectedXmlFileRef]);
  useEffect(() => { selectedXslFileRef.current = selectedXslFile; }, [selectedXslFile, selectedXslFileRef]);

  // ---- Unsaved changes ----
  // Only the active workspace has open files. Anything that would drop them (switching or closing the
  // workspace, closing the window, installing an update) asks first. These helpers read state through
  // refs so they also work from IPC and menu listeners that are registered once on mount.

  // A question shown in a ChoiceDialog; askChoice resolves with the button the user picked
  type ChoiceRequest = { title: string; message: string; buttons: ChoiceButton[]; cancelValue: string; resolve: (value: string) => void };
  const [choiceRequest, setChoiceRequest] = useState<ChoiceRequest | null>(null);
  const choiceRequestRef = useRef<ChoiceRequest | null>(null);

  const askChoice = <T extends string>(title: string, message: string, buttons: ChoiceButton<T>[], cancelValue: T): Promise<T> =>
    new Promise<T>(resolve => {
      // One question at a time: a new one cancels the one that is still open
      const previous = choiceRequestRef.current;
      const request: ChoiceRequest = { title, message, buttons, cancelValue, resolve: resolve as (value: string) => void };
      choiceRequestRef.current = request;
      setChoiceRequest(request);
      previous?.resolve(previous.cancelValue);
    });

  const answerChoice = (value: string) => {
    const request = choiceRequestRef.current;
    choiceRequestRef.current = null;
    setChoiceRequest(null);
    request?.resolve(value);
  };

  // Saves files to disk and marks them as saved. Stops and returns false (after showing the error) if one fails.
  const saveFiles = async (files: OpenFile[]): Promise<boolean> => {
    for (const file of files) {
      // For the file in the editor, take the text from the editor itself. The state can be a few
      // keystrokes behind when Ctrl+S follows typing before React has re-rendered.
      const editor = editorRef.current;
      const content: string = editor && isEditorShowing(editor, file) ? editor.getValue() : file.content;
      try {
        // Mark file as self-saved so the file watcher doesn't treat it as an external change
        const normalizedPath = file.path.replace(/\//g, '\\').toLowerCase();
        recentlySavedPaths.current.add(normalizedPath);
        // Clear the marker after a timeout in case the watcher event never arrives
        setTimeout(() => recentlySavedPaths.current.delete(normalizedPath), 5000);

        await window.electronAPI.saveFile(file.path, content);
      } catch (error) {
        console.error('Error saving file:', error);
        showToast(`Failed to save "${file.name}": ${ipcErrorMessage(error)}`, 'error');
        return false;
      }
      // The saved text is now the file's content; it's still dirty only if it was edited during the save
      const latest: string = editor && isEditorShowing(editor, file) ? editor.getValue() : content;
      setOpenFiles(prev => prev.map(f => f.modelId === file.modelId
        ? { ...f, content: latest, originalContent: content, isDirty: latest !== content }
        : f));
    }
    return true;
  };

  const unsavedChangesButtons = (count: number): ChoiceButton<'save' | 'discard' | 'cancel'>[] => [
    { label: count === 1 ? 'Save' : 'Save All', value: 'save', kind: 'primary' },
    { label: "Don't Save", value: 'discard', kind: 'danger' },
    { label: 'Cancel', value: 'cancel', kind: 'secondary' },
  ];

  // Asks to save the active workspace's unsaved files before `action`. Resolves to true if the action can go ahead.
  const ensureNoUnsavedChanges = async (action: string): Promise<boolean> => {
    const dirty = openFilesRef.current.filter(f => f.isDirty);
    if (dirty.length === 0) return true;
    const list = dirty.map(f => `• ${f.name}`).join('\n');
    const choice = await askChoice(
      'Unsaved changes',
      `${dirty.length === 1 ? 'This file has' : 'These files have'} unsaved changes:\n${list}\n\nSave before ${action}?`,
      unsavedChangesButtons(dirty.length),
      'cancel'
    );
    if (choice === 'cancel') return false;
    if (choice === 'discard') return true;
    return saveFiles(dirty);
  };

  // Makes another workspace (or none, for the new-workspace form) active, after the unsaved-changes check
  const switchWorkspace = async (workspaceId: string | null): Promise<boolean> => {
    if (workspaceId !== activeWorkspaceIdRef.current && !(await ensureNoUnsavedChanges('switching workspace'))) {
      return false;
    }
    setActiveWorkspaceId(workspaceId);
    return true;
  };

  // Paths (relative to the workspace, e.g. "xml/a.xml") being deleted -> names of open files under them with unsaved changes
  const getUnsavedFilesUnder = (relativePaths: string[], isFolder: boolean): string[] => {
    const workspace = activeWorkspaceRef.current;
    if (!workspace) return [];
    const normalize = (p: string) => p.replace(/\//g, '\\').toLowerCase();
    const targets = relativePaths.map(p => normalize(`${workspace.path}\\${p}`));
    return openFilesRef.current
      .filter(f => f.isDirty && targets.some(t => normalize(f.path) === t || (isFolder && normalize(f.path).startsWith(t + '\\'))))
      .map(f => f.name);
  };

  // The main process asks before the window closes (close button, Ctrl+Q)
  useEffect(() => {
    return window.electronAPI.onAppCloseRequested?.(async () => {
      const canClose = await ensureNoUnsavedChanges('closing');
      window.electronAPI.respondToAppClose(canClose);
    });
  }, []);

  // Load recent workspaces on mount
  useEffect(() => {
    const loadRecentWorkspaces = async () => {
      try {
        const recent = await window.electronAPI.getRecentWorkspaces();
        setRecentWorkspaces(recent);
      } catch (error) {
        console.error('Failed to load recent workspaces:', error);
      }
    };
    loadRecentWorkspaces();
  }, [setRecentWorkspaces]);

  // Listen for generation logs
  useEffect(() => {
    if (window.electronAPI) {
      const handleLog = (log: string) => {
        setLogs(prev => prev + log);
      };
      
      const cleanup = window.electronAPI.onGenerationLog(handleLog);
      return cleanup;
    }
  }, []);

  // Listen for update events
  useEffect(() => {
    if (window.electronAPI) {
      const cleanups: (() => void)[] = [];

      const cleanup1 = window.electronAPI.onUpdateAvailable?.((info: any) => {
        setUpdateAvailable(true);
        setUpdateInfo(info);
      });
      if (cleanup1) cleanups.push(cleanup1);

      const cleanup2 = window.electronAPI.onUpdateDownloaded?.((_info: any) => {
        setUpdateDownloaded(true);
        setIsDownloading(false);
      });
      if (cleanup2) cleanups.push(cleanup2);

      const cleanup3 = window.electronAPI.onUpdateProgress?.((progress: any) => {
        setDownloadProgress(progress.percent);
      });
      if (cleanup3) cleanups.push(cleanup3);

      const cleanup4 = window.electronAPI.onUpdateError?.((error: string) => {
        console.error('Update error:', error);
        setIsDownloading(false);
      });
      if (cleanup4) cleanups.push(cleanup4);

      return () => cleanups.forEach(cleanup => cleanup());
    }
  }, []);

  // Files with an open "changed on disk" question, so repeated change events don't stack dialogs
  const externalChangePrompts = useRef<Set<string>>(new Set());

  // An open file changed on disk: show the new content. If it has unsaved changes, ask first instead
  // of overwriting them.
  const reloadChangedFile = async (file: OpenFile, filePath: string, normalizedPath: string) => {
    if (file.isDirty) {
      if (externalChangePrompts.current.has(normalizedPath)) return;
      externalChangePrompts.current.add(normalizedPath);
      const choice = await askChoice(
        'File changed on disk',
        `"${file.name}" was changed outside the editor, and you have unsaved changes in it.\n\nKeep your version, or reload it from disk and lose your changes?`,
        [
          { label: 'Keep My Changes', value: 'keep', kind: 'primary' },
          { label: 'Reload From Disk', value: 'reload', kind: 'danger' },
        ],
        'keep'
      );
      externalChangePrompts.current.delete(normalizedPath);
      // Keeping leaves the file dirty, so saving it later overwrites the version on disk
      if (choice === 'keep') return;
    }

    try {
      const newContent = await window.electronAPI.readFile(filePath);
      // By modelId: the file's position in the list may have changed while the question was open.
      // No remount needed: the editor applies the new content to the file's model as an undoable edit.
      setOpenFiles(files => files.map(f => f.modelId === file.modelId
        ? { ...f, content: newContent, originalContent: newContent, isDirty: false }
        : f));
    } catch (error) {
      console.error('Failed to reload file:', error);
      showToast(`Failed to reload "${file.name}": ${ipcErrorMessage(error)}`, 'error');
    }
  };

  // Listen for file changes (for auto-generate and editor reload)
  useEffect(() => {
    if (!window.electronAPI) return;

    const handleFileChanged = async (data: { workspacePath: string, filePath: string }) => {
      // Check if this is the active workspace
      const workspace = workspacesRef.current.find(w => w.path === data.workspacePath);
      if (!workspace || workspace.id !== activeWorkspaceIdRef.current) return;

      // Normalize paths for comparison (handle different separators)
      const normalizedChangedPath = data.filePath.replace(/\//g, '\\').toLowerCase();

      // If this change was triggered by our own save, skip reloading to preserve undo history
      if (recentlySavedPaths.current.has(normalizedChangedPath)) {
        recentlySavedPaths.current.delete(normalizedChangedPath);
      } else {
        const openFile = openFilesRef.current.find(f => f.path.replace(/\//g, '\\').toLowerCase() === normalizedChangedPath);
        // Not awaited: a question about unsaved changes must not hold up auto-generate
        if (openFile) reloadChangedFile(openFile, data.filePath, normalizedChangedPath);
      }

      // Auto-generate PDF if enabled and files are selected
      if (autoGenerateRef.current && activeWorkspaceRef.current && selectedXmlFileRef.current && selectedXslFileRef.current) {
        setTimeout(() => handleGeneratePDF(), 100);
      }
    };

    const cleanup1 = window.electronAPI.onFileChanged(handleFileChanged);

    // External add/remove of files or folders should refresh the explorer tree
    const handleWorkspaceFilesChanged = (data: { workspacePath: string }) => {
      const workspace = workspacesRef.current.find(w => w.path === data.workspacePath);
      if (!workspace || workspace.id !== activeWorkspaceIdRef.current) return;
      loadWorkspaceFiles(data.workspacePath);
    };
    const cleanup1b = window.electronAPI.onWorkspaceFilesChanged(handleWorkspaceFilesChanged);

    // Listen for workspace restoration - restore tabs without auto-activating
    const cleanup2 = window.electronAPI.onRestoreWorkspaces(async (workspacePaths: string[]) => {
      const restoredWorkspaces: Workspace[] = [];
      for (const workspacePath of workspacePaths) {
        try {
          const isAlreadyOpen = workspacesRef.current.some(w => w.path === workspacePath);
          if (isAlreadyOpen) continue;

          const settings = await window.electronAPI.loadWorkspaceSettings(workspacePath);
          const newWorkspace: Workspace = {
            id: `workspace-${Date.now()}-${Math.random()}`,
            name: settings.workspaceName || workspacePath.split('\\').pop() || 'Workspace',
            path: workspacePath
          };
          restoredWorkspaces.push(newWorkspace);
        } catch (error) {
          console.error('Error restoring workspace:', workspacePath, error);
        }
      }
      if (restoredWorkspaces.length > 0) {
        setWorkspaces(prev => [...prev, ...restoredWorkspaces]);
        // Don't set activeWorkspaceId — user stays on welcome screen
      }
    });

    return () => {
      cleanup1();
      cleanup1b();
      cleanup2();
    };
  }, []);

  const handleOpenFolderAsWorkspace = async () => {
    try {
      // Ask user to select a folder
      const folderPath = await window.electronAPI.selectFolder();
      
      if (!folderPath) {
        return; // User cancelled
      }

      // Check if workspace is already open
      const isAlreadyOpen = workspaces.some(w => w.path === folderPath);

      if (isAlreadyOpen) {
        alert('This workspace is already open');
        // Switch to existing workspace
        const existingWorkspace = workspaces.find(w => w.path === folderPath);
        if (existingWorkspace) {
          await switchWorkspace(existingWorkspace.id);
        }
        return;
      }

      // The new workspace becomes the active one, which drops the current workspace's open files
      if (!(await ensureNoUnsavedChanges('opening another workspace'))) return;

      // Call IPC to validate/setup folder as workspace
      const result = await window.electronAPI.openFolderAsWorkspace(folderPath);

      if (result.success) {
        // Create new workspace object
        const newWorkspace: Workspace = {
          id: Date.now().toString(),
          name: result.workspaceName,
          path: result.workspacePath
        };

        setWorkspaces([...workspaces, newWorkspace]);
        setActiveWorkspaceId(newWorkspace.id);

        // Add to recent workspaces
        await window.electronAPI.addRecentWorkspace(result.workspacePath);
      }
    } catch (error: any) {
      alert(`Failed to open folder as workspace: ${error.message}`);
      console.error('Error opening folder as workspace:', error);
    }
  };

  // File > Open FOP Configuration: open the workspace's fop.xconf (or fopConfigFile) in the editor
  const handleOpenFopConfig = async () => {
    if (!activeWorkspace) {
      showToast('Open a workspace first', 'error');
      return;
    }
    try {
      const { filePath, created } = await window.electronAPI.openFopConfig(activeWorkspace.path);
      await handleFileClick(filePath);
      if (created) showToast('Created fop.xconf with a commented example', 'success');
    } catch (error: any) {
      showToast(error?.message || String(error), 'error');
    }
  };
  // The menu listener is registered once, so it calls the latest handler through a ref
  const openFopConfigRef = useRef(handleOpenFopConfig);
  openFopConfigRef.current = handleOpenFopConfig;

  // Listen for menu events
  useEffect(() => {
    const handleNewWorkspace = async () => {
      if (!(await switchWorkspace(null))) return;
      setShowWorkspaceForm(true);
    };

    const handleChooseFopVersion = () => {
      setShowFopSettings(true);
    };

    const cleanupNewWorkspace = window.electronAPI.onMenuNewWorkspace?.(handleNewWorkspace);
    const cleanupOpenFolder = window.electronAPI.onMenuOpenFolder?.(handleOpenFolderAsWorkspace);
    const cleanupChooseFopVersion = window.electronAPI.onMenuChooseFopVersion?.(handleChooseFopVersion);
    const cleanupOpenFopConfig = window.electronAPI.onMenuOpenFopConfig?.(() => openFopConfigRef.current());

    return () => {
      cleanupNewWorkspace?.();
      cleanupOpenFolder?.();
      cleanupChooseFopVersion?.();
      cleanupOpenFopConfig?.();
    };
  }, [handleOpenFolderAsWorkspace]);

  const handleDownloadUpdate = async () => {
    setIsDownloading(true);
    try {
      await window.electronAPI.downloadUpdate?.();
    } catch (error) {
      console.error('Failed to download update:', error);
      setIsDownloading(false);
    }
  };

  const handleInstallUpdate = async () => {
    // Installing quits the app
    if (!(await ensureNoUnsavedChanges('installing the update'))) return;
    window.electronAPI.quitAndInstall?.();
  };

  // Open workspace by path (for restoration)
  const openWorkspaceByPath = async (workspacePath: string) => {
    try {
      // Check if workspace is already open
      const isAlreadyOpen = workspaces.some(w => w.path === workspacePath);
      if (isAlreadyOpen) {
        console.log('Workspace already open:', workspacePath);
        return;
      }

      // Load workspace settings to get name
      const settings = await window.electronAPI.loadWorkspaceSettings(workspacePath);

      // Create new workspace
      const newWorkspace: Workspace = {
        id: `workspace-${Date.now()}-${Math.random()}`,
        name: settings.workspaceName || workspacePath.split('\\').pop() || 'Workspace',
        path: workspacePath
      };

      setWorkspaces(prev => [...prev, newWorkspace]);
      setActiveWorkspaceId(newWorkspace.id);

      // Add to recent workspaces
      await window.electronAPI.addRecentWorkspace(workspacePath);

      // Update recent workspaces list
      const recent = await window.electronAPI.getRecentWorkspaces();
      setRecentWorkspaces(recent);

      // Start file watcher if auto-generate is enabled
      if (settings.autoGenerate) {
        await window.electronAPI.startFileWatcher(workspacePath);
      }
    } catch (error) {
      console.error('Error opening workspace:', error);
    }
  };

  const handleCreateWorkspace = async (folder: string, name: string) => {
    try {
      // Call IPC to create workspace folder structure
      const result = await window.electronAPI.createWorkspace(folder, name);

      if (result.success) {
        // Check if workspace is already open
        const isAlreadyOpen = workspaces.some(w => w.path === result.workspacePath);

        if (isAlreadyOpen) {
          alert('This workspace is already open');
          // Switch to existing workspace
          const existingWorkspace = workspaces.find(w => w.path === result.workspacePath);
          if (existingWorkspace) {
            setActiveWorkspaceId(existingWorkspace.id);
          }
          setShowWorkspaceForm(false);
          return;
        }

        // Create new workspace object
        const newWorkspace: Workspace = {
          id: Date.now().toString(),
          name: name,
          path: result.workspacePath
        };

        setWorkspaces([...workspaces, newWorkspace]);
        setActiveWorkspaceId(newWorkspace.id);

        // Add to recent workspaces
        await window.electronAPI.addRecentWorkspace(result.workspacePath);

        setShowWorkspaceForm(false);
      }
    } catch (error: any) {
      alert(`Failed to create workspace: ${error.message}`);
      console.error('Error creating workspace:', error);
    }
  };

  const handleCloseWorkspace = async (workspaceId: string) => {
    // Only the active workspace has open files
    if (workspaceId === activeWorkspaceIdRef.current && !(await ensureNoUnsavedChanges('closing the workspace'))) {
      return;
    }

    // Read through refs: they may have changed while the question above was open
    const currentWorkspaces = workspacesRef.current;
    const workspace = currentWorkspaces.find(w => w.id === workspaceId);

    if (workspace) {
      try {
        await window.electronAPI.stopFileWatcher(workspace.path);
      } catch (error) {
        console.error('Failed to stop file watcher:', error);
      }
    }

    const updatedWorkspaces = currentWorkspaces.filter(w => w.id !== workspaceId);
    setWorkspaces(updatedWorkspaces);

    if (activeWorkspaceIdRef.current === workspaceId) {
      if (updatedWorkspaces.length > 0) {
        setActiveWorkspaceId(updatedWorkspaces[0].id);
      } else {
        setActiveWorkspaceId(null);
      }
    }
  };

  // Load workspace files and settings when active workspace changes
  useEffect(() => {
    if (activeWorkspace) {
      loadWorkspaceFiles(activeWorkspace.path);
      loadWorkspaceSettings(activeWorkspace.path);
    } else {
      setWorkspaceFiles({ xml: [], xsl: [] });
      setSelectedXmlFile('');
      setSelectedXslFile('');
      setAutoGenerate(false);
      setOpenFiles([]);
      setActiveFileIndex(-1);
    }
  }, [activeWorkspace]);

  const loadWorkspaceFiles = async (workspacePath: string) => {
    try {
      const files = await window.electronAPI.scanWorkspaceFiles(workspacePath);
      setWorkspaceFiles(files);
    } catch (error) {
      console.error('Error loading workspace files:', error);
    }
  };

  const loadWorkspaceSettings = async (workspacePath: string) => {
    try {
      const settings = await window.electronAPI.loadWorkspaceSettings(workspacePath);
      setSelectedXmlFile(settings.selectedXmlFile || '');
      setSelectedXslFile(settings.selectedXslFile || '');
      setAutoGenerate(settings.autoGenerate || false);

      if (settings.openFiles && settings.openFiles.length > 0) {
        const filesToOpen: OpenFile[] = [];
        for (const relativeFilePath of settings.openFiles) {
          // Tabs are stored relative to the workspace, except files outside it (an absolute fopConfigFile)
          const fullPath = isAbsolutePath(relativeFilePath) ? relativeFilePath : `${workspacePath}\\${relativeFilePath}`;
          try {
            const content = await window.electronAPI.readFile(fullPath);
            const fileName = relativeFilePath.split(/[/\\]/).pop() || relativeFilePath;
            filesToOpen.push({
              path: fullPath,
              name: fileName,
              content: content,
              isDirty: false,
              originalContent: content,
              modelId: newModelId()
            });
          } catch (error) {
            console.error(`Failed to restore file ${relativeFilePath}:`, error);
          }
        }
        setOpenFiles(filesToOpen);
        if (filesToOpen.length > 0) {
          setActiveFileIndex(0);
        } else {
          setActiveFileIndex(-1);
        }
      } else {
        setOpenFiles([]);
        setActiveFileIndex(-1);
      }
    } catch (error) {
      console.error('Error loading workspace settings:', error);
      setOpenFiles([]);
      setActiveFileIndex(-1);
    }
  };

  const saveWorkspaceSettings = async () => {
    if (!activeWorkspace) return;

    try {
      const settings = {
        workspaceName: activeWorkspace.name,
        selectedXmlFile,
        selectedXslFile,
        autoGenerate,
        // Not the generated FO: it's replaced by every generation
        openFiles: openFiles.filter(f => !f.readOnly).map(f => f.path.replace(activeWorkspace.path + '\\', ''))
      };
      await window.electronAPI.saveWorkspaceSettings(activeWorkspace.path, settings);
    } catch (error) {
      console.error('Error saving workspace settings:', error);
    }
  };

  // Save settings when toolbar selections change or files open/close
  useEffect(() => {
    if (activeWorkspace && (selectedXmlFile || selectedXslFile || openFiles.length > 0)) {
      saveWorkspaceSettings();
    }
  }, [selectedXmlFile, selectedXslFile, autoGenerate, openFiles]);

  // Start/stop file watcher when auto-generate changes
  useEffect(() => {
    if (activeWorkspace) {
      if (autoGenerate) {
        window.electronAPI.startFileWatcher(activeWorkspace.path)
          .then(() => console.log('File watcher started for:', activeWorkspace.path))
          .catch(err => console.error('Failed to start file watcher:', err));
      } else {
        window.electronAPI.stopFileWatcher(activeWorkspace.path)
          .then(() => console.log('File watcher stopped for:', activeWorkspace.path))
          .catch(err => console.error('Failed to stop file watcher:', err));
      }
    }
  }, [autoGenerate, activeWorkspace]);

  // Save open workspaces whenever the workspace list changes
  useEffect(() => {
    const workspacePaths = workspaces.map(w => w.path);
    window.electronAPI.saveLastOpenedWorkspaces(workspacePaths)
      .catch(err => console.error('Failed to save open workspaces:', err));
  }, [workspaces]);

  // A search result in another file is highlighted once the editor shows that file. The editor is
  // created once and switches models when the active file changes, so check after each change.
  const applyPendingHighlight = () => {
    const editor = editorRef.current;
    const active = openFiles[activeFileIndex];
    if (!pendingHighlight || !editor || !active) return;
    if (!isEditorShowing(editor, active)) return;
    revealLineInEditor(pendingHighlight.line, pendingHighlight.column, pendingHighlight.matchLength);
    setPendingHighlight(null);
  };

  useEffect(() => {
    applyPendingHighlight();
  }, [pendingHighlight, activeFileIndex, openFiles]);

  // Scroll to and select the given line (and optional column range) in the currently mounted editor
  const revealLineInEditor = (line: number, column?: number, matchLength?: number) => {
    const editor = editorRef.current;
    if (!editor) return;

    editor.revealLineInCenter(line);

    const model = editor.getModel();
    const startColumn = column ?? 1;
    const endColumn = column !== undefined && matchLength !== undefined
      ? column + matchLength
      : (model?.getLineMaxColumn(line) ?? startColumn);

    editor.setSelection({
      startLineNumber: line,
      startColumn,
      endLineNumber: line,
      endColumn,
    });
    editor.focus();
  };

  const handleFileClick = async (filePath: string, line?: number, column?: number, matchLength?: number) => {
    if (!activeWorkspace) return;

    // Normalize path separators - convert forward slashes to backslashes
    const normalizedFilePath = filePath.replace(/\//g, '\\');
    // Workspace-relative, or absolute for files outside xml/ and xsl/ (such as the FOP configuration)
    const isAbsolute = isAbsolutePath(normalizedFilePath);
    const fullPath = isAbsolute ? normalizedFilePath : `${activeWorkspace.path}\\${normalizedFilePath}`;
    // Display name: remove xml/ or xsl/ prefix but keep nested folder structure
    const displayName = isAbsolute
      ? normalizedFilePath.split('\\').pop() || normalizedFilePath
      : filePath.replace(/^(xml|xsl)[/\\]/, '');

    // Check if file is already open - use case-insensitive comparison with normalized separators
    const existingIndex = openFiles.findIndex(f => {
      const normalizedOpenPath = f.path.toLowerCase().replace(/\//g, '\\');
      const normalizedFullPath = fullPath.toLowerCase().replace(/\//g, '\\');
      return normalizedOpenPath === normalizedFullPath;
    });
    if (existingIndex !== -1) {
      if (existingIndex === activeFileIndex) {
        // Already the active tab - its editor instance is already mounted, highlight now
        if (line !== undefined) revealLineInEditor(line, column, matchLength);
      } else {
        setActiveFileIndex(existingIndex);
        if (line !== undefined) setPendingHighlight({ line, column, matchLength });
      }
      return;
    }

    try {
      const content = await window.electronAPI.readFile(fullPath);
      const newFile: OpenFile = {
        path: fullPath,
        name: displayName,
        content: content,
        isDirty: false,
        originalContent: content,
        modelId: newModelId()
      };

      setOpenFiles([...openFiles, newFile]);
      setActiveFileIndex(openFiles.length);
      if (line !== undefined) setPendingHighlight({ line, column, matchLength });
    } catch (error) {
      console.error('Error loading file:', error);
      alert(`Failed to load file: ${ipcErrorMessage(error)}`);
    }
  };

  const handleCloseFile = async (closeIndex: number) => {
    const file = openFiles[closeIndex];
    if (!file) return;

    if (file.isDirty) {
      const choice = await askChoice(
        'Unsaved changes',
        `"${file.name}" has unsaved changes. Save before closing?`,
        unsavedChangesButtons(1),
        'cancel'
      );
      if (choice === 'cancel') return;
      if (choice === 'save' && !(await saveFiles([file]))) return;
    }

    // Read through refs and find the tab by modelId: tabs may have changed while the question was open
    const currentFiles = openFilesRef.current;
    const index = currentFiles.findIndex(f => f.modelId === file.modelId);
    if (index === -1) return;
    const activeFileIndex = activeFileIndexRef.current;

    const newOpenFiles = currentFiles.filter((_, i) => i !== index);
    setOpenFiles(prev => prev.filter(f => f.modelId !== file.modelId));

    if (activeFileIndex === index) {
      if (newOpenFiles.length === 0) {
        setActiveFileIndex(-1);
      } else if (index >= newOpenFiles.length) {
        setActiveFileIndex(newOpenFiles.length - 1);
      } else {
        setActiveFileIndex(index);
      }
    } else if (activeFileIndex > index) {
      setActiveFileIndex(activeFileIndex - 1);
    }
  };

  const handleFileRenamed = (oldPath: string, newPath: string) => {
    if (!activeWorkspace) return;

    // Normalize path separators - convert forward slashes to backslashes
    const normalizedOldPath = oldPath.replace(/\//g, '\\');
    const normalizedNewPath = newPath.replace(/\//g, '\\');
    
    const oldFullPath = `${activeWorkspace.path}\\${normalizedOldPath}`;
    const newFullPath = `${activeWorkspace.path}\\${normalizedNewPath}`;
    // Display name: remove xml/ or xsl/ prefix but keep nested folder structure
    const newDisplayName = newPath.replace(/^(xml|xsl)[/\\]/, '');

    // Update open files - use case-insensitive comparison and normalize separators
    const updatedFiles = openFiles.map(file => {
      const normalizedFilePath = file.path.toLowerCase().replace(/\//g, '\\');
      const normalizedOldFullPath = oldFullPath.toLowerCase().replace(/\//g, '\\');
      
      if (normalizedFilePath === normalizedOldFullPath) {
        return {
          ...file,
          path: newFullPath,
          name: newDisplayName
        };
      }
      return file;
    });
    
    setOpenFiles(updatedFiles);

    // Update toolbar selections
    if (selectedXmlFile === oldPath) {
      setSelectedXmlFile(newPath);
    }
    if (selectedXslFile === oldPath) {
      setSelectedXslFile(newPath);
    }
  };

  const handleFileDeleted = (filePath: string) => {
    if (!activeWorkspace) return;

    // Normalize path separators
    const normalizedFilePath = filePath.replace(/\//g, '\\');
    const fullPath = `${activeWorkspace.path}\\${normalizedFilePath}`;

    // Find the index of the deleted file
    const deletedFileIndex = openFiles.findIndex(file => {
      const normalizedOpenFilePath = file.path.toLowerCase().replace(/\//g, '\\');
      const normalizedFullPath = fullPath.toLowerCase().replace(/\//g, '\\');
      return normalizedOpenFilePath === normalizedFullPath;
    });

    // Remove deleted file from open files
    if (deletedFileIndex !== -1) {
      const updatedFiles = openFiles.filter((_, index) => index !== deletedFileIndex);
      setOpenFiles(updatedFiles);

      // Update active file index
      if (deletedFileIndex === activeFileIndex) {
        // Deleted file was active, switch to another tab or -1 if no tabs left
        if (updatedFiles.length > 0) {
          setActiveFileIndex(Math.min(deletedFileIndex, updatedFiles.length - 1));
        } else {
          setActiveFileIndex(-1);
        }
      } else if (activeFileIndex > deletedFileIndex) {
        setActiveFileIndex(activeFileIndex - 1);
      }
    }

    // Clear toolbar selections if deleted file was selected
    if (selectedXmlFile === filePath) {
      setSelectedXmlFile('');
    }
    if (selectedXslFile === filePath) {
      setSelectedXslFile('');
    }
  };

  const handleEditorChange = (value: string | undefined) => {
    if (activeFileIndex === -1 || value === undefined) return;

    const updatedFiles = [...openFiles];
    updatedFiles[activeFileIndex] = {
      ...updatedFiles[activeFileIndex],
      content: value,
      isDirty: value !== updatedFiles[activeFileIndex].originalContent
    };
    setOpenFiles(updatedFiles);
  };

  const handleSaveFile = async () => {
    if (activeFileIndex === -1) return;

    const file = openFiles[activeFileIndex];
    if (file.readOnly) {
      showToast('The generated FO is read-only. Use Save FO As to keep a copy.', 'info');
      return;
    }
    // saveFiles shows its own error toast
    if (await saveFiles([file])) {
      showToast(`Saved "${file.name}"`, 'success');
    }
  };

  const handleGeneratePDF = async () => {
    // Use refs to access current state (important for event handlers)
    const currentWorkspace = activeWorkspaceRef.current;
    const currentXmlFile = selectedXmlFileRef.current;
    const currentXslFile = selectedXslFileRef.current;

    if (!currentWorkspace || !currentXmlFile || !currentXslFile) {
      alert('Please select both XML and XSL files');
      return;
    }

    const generationId = ++generationCounterRef.current;
    latestGenerationRef.current.set(currentWorkspace.id, generationId);
    const isLatest = () => latestGenerationRef.current.get(currentWorkspace.id) === generationId;

    setGenerating(currentWorkspace.id, true);
    try {
      setLogs('');

      const xmlPath = `${currentWorkspace.path}\\${currentXmlFile}`;
      const xslPath = `${currentWorkspace.path}\\${currentXslFile}`;
      const xslFolder = `${currentWorkspace.path}\\xsl`;

      const result = await window.electronAPI.generatePdf(currentWorkspace.path, xmlPath, xslPath, xslFolder);
      if (!isLatest()) return;
      // Cancelled: keep the previous preview and its problems. Superseded results are never the latest.
      if (!result.success && (result.cancelled || result.superseded)) return;

      const diagnostics = result.diagnostics ?? [];
      setGenerationResults(prev => new Map(prev).set(currentWorkspace.id, { failed: !result.success, diagnostics }));
      setWorkspaceFos(prev => {
        const next = new Map(prev);
        if (result.foPath) next.set(currentWorkspace.id, { path: result.foPath, xmlFile: currentXmlFile });
        else next.delete(currentWorkspace.id);
        return next;
      });

      if (result.success) {
        const timestamp = new Date().getTime();
        const pdf: PreviewPdf = {
          url: `file:///${result.outputPath.replace(/\\/g, '/')}?t=${timestamp}`,
          path: result.outputPath,
          xmlFile: currentXmlFile,
          xslFile: currentXslFile,
        };
        setWorkspacePdfs(prev => new Map(prev).set(currentWorkspace.id, pdf));
      } else {
        // Clear PDF viewer on generation failure
        setWorkspacePdfs(prev => {
          const next = new Map(prev);
          next.delete(currentWorkspace.id);
          return next;
        });
        // Show what went wrong. Only if it's this workspace's: the panel belongs to the active one.
        if (diagnostics.length > 0 && activeWorkspaceRef.current?.id === currentWorkspace.id) {
          setShowLogs(true);
        }
      }
    } catch (error: any) {
      // generatePdf reports failures in its result; this is the IPC call itself failing
      console.error('Error generating PDF:', error);
      if (!isLatest()) return;
      setGenerationResults(prev => new Map(prev).set(currentWorkspace.id, { failed: true, diagnostics: [] }));
      setLogs(prev => prev + `\n\n✗ Error: ${error.message}\n`);
      // Clear PDF viewer on error
      setWorkspacePdfs(prev => {
        const next = new Map(prev);
        next.delete(currentWorkspace.id);
        return next;
      });
    } finally {
      if (isLatest()) setGenerating(currentWorkspace.id, false);
    }
  };

  const handleCancelGeneration = (workspacePath: string) => {
    window.electronAPI.cancelGeneration(workspacePath).catch(error => {
      console.error('Error cancelling generation:', error);
    });
  };

  // ---- Getting the PDF out: Save PDF As and Open in default PDF viewer ----
  // Also called from menu listeners registered once on mount, so state is read through refs.
  const workspacePdfsRef = useRef(workspacePdfs);
  useEffect(() => { workspacePdfsRef.current = workspacePdfs; }, [workspacePdfs]);

  // The active workspace and the PDF its preview shows, or null (after telling the user) if there is none
  const currentPreviewPdf = (): { workspace: Workspace; pdf: PreviewPdf } | null => {
    const workspace = activeWorkspaceRef.current;
    const pdf = workspace ? workspacePdfsRef.current.get(workspace.id) : undefined;
    if (!workspace || !pdf) {
      showToast('There is no PDF yet. Generate one first.', 'info');
      return null;
    }
    return { workspace, pdf };
  };

  const handleSavePdfAs = async () => {
    const current = currentPreviewPdf();
    if (!current) return;
    try {
      const result = await window.electronAPI.savePdfAs(current.workspace.path, current.pdf.path, current.pdf.xmlFile);
      if (result) showToast(`Saved PDF to ${result.filePath}`, 'success');
    } catch (error: any) {
      showToast(`Failed to save PDF: ${error?.message ?? error}`, 'error');
    }
  };

  const handleSaveFoAs = async () => {
    const workspace = activeWorkspaceRef.current;
    const fo = workspace ? workspaceFosRef.current.get(workspace.id) : undefined;
    if (!workspace || !fo) {
      showToast('There is no generated FO yet. Generate the PDF first.', 'info');
      return;
    }
    try {
      const result = await window.electronAPI.saveFoAs(workspace.path, fo.path, fo.xmlFile);
      if (result) showToast(`Saved FO to ${result.filePath}`, 'success');
    } catch (error: any) {
      showToast(`Failed to save FO: ${error?.message ?? error}`, 'error');
    }
  };

  const handleOpenPdfExternally = async () => {
    const current = currentPreviewPdf();
    if (!current) return;
    try {
      await window.electronAPI.openPdfExternally(current.pdf.path, current.pdf.xmlFile);
    } catch (error: any) {
      showToast(`Failed to open PDF: ${error?.message ?? error}`, 'error');
    }
  };

  useEffect(() => {
    const cleanupSave = window.electronAPI.onMenuSavePdf?.(() => handleSavePdfAs());
    const cleanupSaveFo = window.electronAPI.onMenuSaveFo?.(() => handleSaveFoAs());
    const cleanupOpen = window.electronAPI.onMenuOpenPdf?.(() => handleOpenPdfExternally());
    return () => {
      cleanupSave?.();
      cleanupSaveFo?.();
      cleanupOpen?.();
    };
  }, []);

  // A problem in the Output panel was clicked: open its file at its line
  const handleOpenDiagnostic = (diagnostic: Diagnostic) => {
    if (isInGeneratedFo(diagnostic) && diagnostic.line !== undefined) {
      openGeneratedFo(diagnostic.file!, diagnostic.line, diagnostic.column);
      return;
    }
    const workspace = activeWorkspaceRef.current;
    const relativePath = workspace ? workspaceRelativePath(diagnostic.file, workspace.path) : null;
    if (!relativePath || diagnostic.line === undefined) return;
    handleFileClick(relativePath, diagnostic.line, diagnostic.column);
  };

  // Shows a generated FO file read-only, at a line. There is at most one such tab: it shows the FO of the
  // generation whose problem was clicked last, replacing an older one.
  const openGeneratedFo = async (foPath: string, line: number, column?: number) => {
    const files = openFilesRef.current;
    const existing = files.findIndex(f => f.readOnly && isSameFile(f.path, foPath));
    if (existing !== -1) {
      if (existing === activeFileIndexRef.current) revealLineInEditor(line, column);
      else {
        setActiveFileIndex(existing);
        setPendingHighlight({ line, column });
      }
      return;
    }

    let content: string;
    try {
      content = await window.electronAPI.readFile(foPath);
    } catch {
      showToast('The generated FO no longer exists. Generate the PDF again.', 'error');
      return;
    }
    const tab: OpenFile = {
      path: foPath,
      name: 'Generated FO',
      content,
      originalContent: content,
      isDirty: false,
      readOnly: true,
      modelId: newModelId(),
    };
    const current = openFilesRef.current;
    const older = current.findIndex(f => f.readOnly);
    if (older !== -1) {
      setOpenFiles(current.map((f, i) => (i === older ? tab : f)));
      setActiveFileIndex(older);
    } else {
      setOpenFiles([...current, tab]);
      setActiveFileIndex(current.length);
    }
    setPendingHighlight({ line, column });
  };

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl+S: Save file
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        handleSaveFile();
      }
      
      // Ctrl+W: Close current tab
      if ((e.ctrlKey || e.metaKey) && e.key === 'w') {
        e.preventDefault();
        if (activeWorkspace && openFiles.length > 0 && activeFileIndex >= 0) {
          handleCloseFile(activeFileIndex);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeFileIndex, openFiles, activeWorkspace]);

  const handleToggleFileExplorer = () => {
    setShowFileExplorer(!showFileExplorer);
    setShowSearch(false);
  };

  const handleToggleSearch = () => {
    setShowSearch(!showSearch);
    setShowFileExplorer(false);
  };

  const handleResizeMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    isResizing.current = true;
    resizeStartX.current = e.clientX;
    resizeStartPct.current = pdfPanelPct;
    setIsDragging(true);
    document.body.classList.add('resizing');
  };

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => {
      if (!isResizing.current || !appContentRef.current) return;
      const dx = e.clientX - resizeStartX.current;
      const containerWidth = appContentRef.current.offsetWidth;
      const dPct = (dx / containerWidth) * 100;
      const newPct = Math.min(50, Math.max(25, resizeStartPct.current - dPct));
      setPdfPanelPct(newPct);
    };

    const onMouseUp = () => {
      if (isResizing.current) {
        isResizing.current = false;
        setIsDragging(false);
        document.body.classList.remove('resizing');
      }
    };

    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseup', onMouseUp);
    return () => {
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseup', onMouseUp);
    };
  }, []);

  return (
    <div className="app-container">
      {isDragging && <div className="resize-drag-overlay" />}
      <UpdateBanner
        updateAvailable={updateAvailable}
        updateInfo={updateInfo}
        updateDownloaded={updateDownloaded}
        isDownloading={isDownloading}
        downloadProgress={downloadProgress}
        onDownloadUpdate={handleDownloadUpdate}
        onInstallUpdate={handleInstallUpdate}
      />

      <WorkspaceTabBar
        workspaces={workspaces}
        activeWorkspaceId={activeWorkspaceId}
        showWorkspaceForm={showWorkspaceForm}
        onSelectWorkspace={async (id) => {
          if (!(await switchWorkspace(id))) return;
          if (id === null) {
            setShowWorkspaceForm(true);
          }
        }}
        onCloseWorkspace={handleCloseWorkspace}
        onNewWorkspace={async () => {
          if (!(await switchWorkspace(null))) return;
          setShowWorkspaceForm(true);
        }}
        onCloseWorkspaceForm={() => {
          setShowWorkspaceForm(false);
          // Switch to last workspace if available and no workspace is currently active
          if (workspaces.length > 0 && activeWorkspaceId === null) {
            setActiveWorkspaceId(workspaces[workspaces.length - 1].id);
          }
        }}
      />

      <div className="app-content" ref={appContentRef} style={{ gridTemplateColumns: `${100 - pdfPanelPct}fr 4px ${pdfPanelPct}fr` }}>
        {workspaces.length === 0 && !showWorkspaceForm ? (
          <div style={{ gridColumn: '1 / -1' }}>
            <NoWorkspaceView
              recentWorkspaces={recentWorkspaces}
              onNewWorkspace={() => {
                setShowWorkspaceForm(true);
                setActiveWorkspaceId(null);
              }}
              onOpenWorkspace={openWorkspaceByPath}
              onOpenFolder={handleOpenFolderAsWorkspace}
            />
          </div>
        ) : showWorkspaceForm && activeWorkspaceId === null ? (
          <div style={{ gridColumn: '1 / -1' }}>
            <WorkspaceForm
              onCreateWorkspace={handleCreateWorkspace}
              onCancel={() => setShowWorkspaceForm(false)}
              showCancel={workspaces.length > 0}
            />
          </div>
        ) : (
          <>
            <div className="left-panel">
              {workspaces.map(workspace => {
                const isActive = workspace.id === activeWorkspaceId;
                return (
                  <div
                    key={workspace.id}
                    style={{
                      display: isActive ? 'flex' : 'none',
                      flexDirection: 'column',
                      height: '100%',
                      overflow: 'hidden'
                    }}
                  >
                    <Toolbar
                      workspaceFiles={workspaceFiles}
                      selectedXmlFile={selectedXmlFile}
                      selectedXslFile={selectedXslFile}
                      autoGenerate={autoGenerate}
                      onSelectXmlFile={setSelectedXmlFile}
                      onSelectXslFile={setSelectedXslFile}
                      onToggleAutoGenerate={setAutoGenerate}
                      onGeneratePDF={handleGeneratePDF}
                      isGenerating={generatingWorkspaces.has(workspace.id)}
                      onCancelGeneration={() => handleCancelGeneration(workspace.path)}
                      hasPdf={workspacePdfs.has(workspace.id)}
                      onSavePdf={handleSavePdfAs}
                      hasFo={workspaceFos.has(workspace.id)}
                      onSaveFo={handleSaveFoAs}
                      onOpenPdf={handleOpenPdfExternally}
                    />

                    <div className="workspace-layout" style={{ flex: 1, display: 'flex', overflow: 'hidden' }}>
                      <IconBar
                        showFileExplorer={showFileExplorer}
                        showSearch={showSearch}
                        onToggleFileExplorer={handleToggleFileExplorer}
                        onToggleSearch={handleToggleSearch}
                        onOpenSettings={() => setShowSettings(true)}
                      />

                      {(showFileExplorer || showSearch) && (
                        <div className="side-panel">
                          {showFileExplorer && (
                            <FileExplorer
                              workspace={workspace}
                              workspaceFiles={workspaceFiles}
                              onFileClick={handleFileClick}
                              onFilesChanged={() => loadWorkspaceFiles(workspace.path)}
                              onFileRenamed={handleFileRenamed}
                              onFileDeleted={handleFileDeleted}
                              getUnsavedFiles={getUnsavedFilesUnder}
                            />
                          )}
                          {showSearch && (
                            <SearchPanel 
                              workspace={workspace}
                              onFileClick={handleFileClick}
                              searchQuery={searchQuery}
                              setSearchQuery={setSearchQuery}
                              caseSensitive={searchCaseSensitive}
                              setCaseSensitive={setSearchCaseSensitive}
                              useRegex={searchUseRegex}
                              setUseRegex={setSearchUseRegex}
                              isSearching={searchIsSearching}
                              setIsSearching={setSearchIsSearching}
                              results={searchResults}
                              setResults={setSearchResults}
                              error={searchError}
                              setError={setSearchError}
                              expandedFiles={searchExpandedFiles}
                              setExpandedFiles={setSearchExpandedFiles}
                            />
                          )}
                        </div>
                      )}

                      {/* Open files belong to the active workspace only, so only it gets an editor.
                          Hidden editors on the same models would overwrite its saved view state. */}
                      {isActive && (
                        <EditorPane
                          openFiles={openFiles}
                          activeFileIndex={activeFileIndex}
                          onEditorChange={handleEditorChange}
                          onEditorMount={(editor) => {
                            editorRef.current = editor;
                            applyPendingHighlight();
                          }}
                          onCloseFile={handleCloseFile}
                          onSelectFile={setActiveFileIndex}
                          diagnostics={activeDiagnostics}
                        />
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="resize-handle" onMouseDown={handleResizeMouseDown} />

            {workspaces.map(workspace => {
              if (workspace.id !== activeWorkspaceId) return null;
              const pdf = workspacePdfs.get(workspace.id);
              return (
                <PdfViewer
                  key={`pdf-panel-${workspace.id}`}
                  pdfUrl={pdf?.url}
                  pdfPath={pdf?.path}
                  workspaceName={workspace.name}
                  failed={generationResults.get(workspace.id)?.failed ?? false}
                  source={pdf && { xmlFile: pdf.xmlFile, xslFile: pdf.xslFile }}
                  // The toolbar's selection is the active workspace's, which this one is
                  selectionChanged={!!pdf && (pdf.xmlFile !== selectedXmlFile || pdf.xslFile !== selectedXslFile)}
                />
              );
            })}
          </>
        )}

        <LogPanel
          logs={logs}
          showLogs={showLogs}
          onClearLogs={() => setLogs('')}
          onHideLogs={() => setShowLogs(false)}
          onShowLogs={() => setShowLogs(true)}
          diagnostics={activeDiagnostics}
          workspacePath={activeWorkspace?.path ?? ''}
          onOpenDiagnostic={handleOpenDiagnostic}
        />
        
        {/* FOP Settings Dialog */}
        <FopSettingsDialog
          isOpen={showFopSettings}
          onClose={() => setShowFopSettings(false)}
          beforeRestart={() => ensureNoUnsavedChanges('restarting')}
        />

        {/* Settings Dialog (FOP/JRE paths + preferences) */}
        <SettingsDialog
          isOpen={showSettings}
          onClose={() => setShowSettings(false)}
          beforeRestart={() => ensureNoUnsavedChanges('restarting')}
        />

        {/* Questions about unsaved changes (see askChoice) */}
        {choiceRequest && (
          <ChoiceDialog
            title={choiceRequest.title}
            message={choiceRequest.message}
            buttons={choiceRequest.buttons}
            cancelValue={choiceRequest.cancelValue}
            onChoose={answerChoice}
          />
        )}
      </div>
    </div>
  );
}

function App() {
  return (
    <WorkspaceProvider>
      <AppContent />
    </WorkspaceProvider>
  );
}

export default App;
