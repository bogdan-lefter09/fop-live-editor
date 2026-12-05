import { Diagnostic } from '../types';
import { formatLocation, summary, workspaceRelativePath } from '../diagnostics';

interface LogPanelProps {
  logs: string;
  showLogs: boolean;
  onClearLogs: () => void;
  onHideLogs: () => void;
  onShowLogs: () => void;
  // Errors and warnings of the last generation, listed above the log
  diagnostics?: Diagnostic[];
  // Workspace folder, to show locations relative to it and to know which can be opened
  workspacePath?: string;
  // Opens the diagnostic's file at its line (only offered for files inside the workspace)
  onOpenDiagnostic?: (diagnostic: Diagnostic) => void;
}

export const LogPanel = ({
  logs,
  showLogs,
  onClearLogs,
  onHideLogs,
  onShowLogs,
  diagnostics = [],
  workspacePath = '',
  onOpenDiagnostic,
}: LogPanelProps) => {
  const problems = summary(diagnostics);

  return (
    <>
      {/* Bottom Panel */}
      {showLogs && (
        <div className="bottom-panel">
          <div className="logs-header">
            <h3>Output / Errors{problems && <span className="logs-summary"> ({problems})</span>}</h3>
            <div className="logs-actions">
              <button onClick={onClearLogs}>Clear</button>
              <button onClick={onHideLogs}>Hide</button>
            </div>
          </div>
          {diagnostics.length > 0 && (
            <ul className="diagnostics-list" aria-label="Problems">
              {diagnostics.map((d, i) => {
                const location = formatLocation(d, workspacePath);
                const canOpen = !!onOpenDiagnostic && d.line !== undefined && workspaceRelativePath(d.file, workspacePath) !== null;
                const content = (
                  <>
                    <span className="diagnostic-icon" aria-label={d.severity}>{d.severity === 'error' ? '✗' : '⚠'}</span>
                    <span className="diagnostic-message">{d.message}</span>
                    {location && <span className="diagnostic-location">{location}</span>}
                  </>
                );
                return (
                  <li key={i} className={`diagnostic diagnostic-${d.severity}`}>
                    {canOpen ? (
                      <button className="diagnostic-open" title={`Open ${location}`} onClick={() => onOpenDiagnostic!(d)}>
                        {content}
                      </button>
                    ) : (
                      <div className="diagnostic-static">{content}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <pre className="logs-content">{logs || 'No output yet...'}</pre>
        </div>
      )}

      {/* Logs Toggle Button */}
      {!showLogs && (
        <button className="logs-toggle" onClick={onShowLogs}>
          Show Output / Errors{problems && ` (${problems})`}
        </button>
      )}
    </>
  );
};
