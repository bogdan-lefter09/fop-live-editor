import { PdfJsViewer } from './PdfJsViewer';

interface PdfViewerProps {
  // Changes with every generation (file URL with a timestamp); undefined while there is no PDF
  pdfUrl: string | undefined;
  // The generated preview file
  pdfPath?: string;
  workspaceName: string;
  // Whether the last generation for this workspace failed
  failed: boolean;
  // The XML and XSL (workspace-relative, e.g. xml/invoice.xml) that produced the PDF shown
  source?: { xmlFile: string; xslFile: string };
  // The toolbar now selects another pair than the one that produced the PDF shown
  selectionChanged?: boolean;
}

// "xml/sub/invoice.xml" -> "sub/invoice.xml", as in the toolbar's file lists
const displayName = (file: string) => file.replace(/^(xml|xsl)\//, '');

export const PdfViewer = ({ pdfUrl, pdfPath, workspaceName, failed, source, selectionChanged }: PdfViewerProps) => {
  return (
    <div className="right-panel">
      {pdfUrl && source && (
        <div className="pdf-source" aria-label="Rendered from">
          <span className="pdf-source-file" title={source.xmlFile}>{displayName(source.xmlFile)}</span>
          <span className="pdf-source-times" aria-hidden="true">×</span>
          <span className="pdf-source-file" title={source.xslFile}>{displayName(source.xslFile)}</span>
          {selectionChanged && (
            <span className="pdf-source-note" title="The toolbar selects other files. Generate the PDF to see them.">
              (other files selected; not generated yet)
            </span>
          )}
        </div>
      )}
      <div className="pdf-viewer">
        {pdfUrl && pdfPath ? (
          <PdfJsViewer pdfPath={pdfPath} pdfUrl={pdfUrl} label={`PDF Preview - ${workspaceName}`} />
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
