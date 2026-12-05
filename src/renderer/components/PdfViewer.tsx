interface PdfViewerProps {
  pdfUrl: string | undefined;
  workspaceName: string;
  // Whether the last generation for this workspace failed
  failed: boolean;
}

export const PdfViewer = ({ pdfUrl, workspaceName, failed }: PdfViewerProps) => {
  return (
    <div className="right-panel">
      <div className="pdf-viewer">
        {pdfUrl ? (
          <iframe
            key={pdfUrl}
            src={pdfUrl}
            style={{ width: '100%', height: '100%', border: 'none' }}
            title={`PDF Preview - ${workspaceName}`}
          />
        ) : (
          <div className="pdf-placeholder">
            {failed ? (
              <>
                <p>❌ PDF Generation Failed</p>
                <p>Check the Output/Errors panel for details</p>
              </>
            ) : (
              <>
                <p>No PDF generated yet</p>
                <p>Select XML and XSL files, then click Generate PDF</p>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
