import { useEffect, useRef, useState } from 'react';
// Must come before pdf_viewer.mjs, which reads the global pdfjsLib that it sets
import { pdfjs } from '../pdfjsSetup';
import { EventBus, LinkTarget, PDFLinkService, PDFViewer } from 'pdfjs-dist/web/pdf_viewer.mjs';
import 'pdfjs-dist/web/pdf_viewer.css';

// Renders a preview PDF with pdf.js. A new pdfPath (a regeneration) replaces the document in the same
// viewer and keeps the zoom and scroll position, where an <iframe> would start over at page 1.

interface PdfJsViewerProps {
  // The generated preview to show; read through the main process (see readPreviewPdf)
  pdfPath: string;
  // Accessible name of the viewer, e.g. "PDF Preview - ws"
  label: string;
  // Changes with every generation; exposed as data-src for tests
  pdfUrl: string;
}

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

export const PdfJsViewer = ({ pdfPath, label, pdfUrl }: PdfJsViewerProps) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerElementRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<PDFViewer | null>(null);
  const eventBusRef = useRef<EventBus | null>(null);
  const linkServiceRef = useRef<PDFLinkService | null>(null);
  const documentRef = useRef<pdfjs.PDFDocumentProxy | null>(null);

  const [scale, setScale] = useState(1);
  const [page, setPage] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [error, setError] = useState<string | null>(null);
  // Set once the current document's pages are laid out (and the previous view restored); tests wait for it
  const [shownPath, setShownPath] = useState<string | null>(null);

  // One viewer for the component's lifetime
  useEffect(() => {
    const container = containerRef.current!;
    const eventBus = new EventBus();
    // Without a target, a link in the PDF (fo:basic-link external-destination) would navigate the app
    // window itself. As a new window, the main process opens it in the default browser instead.
    const linkService = new PDFLinkService({
      eventBus,
      externalLinkTarget: LinkTarget.BLANK,
      externalLinkRel: 'noopener noreferrer nofollow',
    });
    const viewer = new PDFViewer({ container, viewer: viewerElementRef.current!, eventBus, linkService });
    linkService.setViewer(viewer);
    eventBus.on('scalechanging', (e: { scale: number }) => setScale(e.scale));
    eventBus.on('pagechanging', (e: { pageNumber: number }) => setPage(e.pageNumber));
    viewerRef.current = viewer;
    eventBusRef.current = eventBus;
    linkServiceRef.current = linkService;
    return () => {
      viewer.setDocument(null as any);
      void documentRef.current?.destroy();
      documentRef.current = null;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let doc: pdfjs.PDFDocumentProxy;
      try {
        const data = await window.electronAPI.readPreviewPdf(pdfPath);
        doc = await pdfjs.getDocument({ data }).promise;
      } catch (err: any) {
        if (!cancelled) setError(err?.message ?? String(err));
        return;
      }
      const viewer = viewerRef.current;
      const container = containerRef.current;
      if (cancelled || !viewer || !container) {
        void doc.destroy();
        return;
      }
      setError(null);

      // The view of the document being replaced, to restore on the new one
      const previous = documentRef.current
        ? { scale: viewer.currentScaleValue, top: container.scrollTop, left: container.scrollLeft }
        : null;
      eventBusRef.current!.on('pagesinit', () => {
        viewer.currentScaleValue = previous?.scale || 'page-width';
        if (previous) {
          container.scrollTop = previous.top;
          container.scrollLeft = previous.left;
        }
        setShownPath(pdfPath);
      }, { once: true });

      const old = documentRef.current;
      documentRef.current = doc;
      viewer.setDocument(doc);
      linkServiceRef.current!.setDocument(doc);
      setPageCount(doc.numPages);
      void old?.destroy();
    })();
    return () => {
      cancelled = true;
    };
  }, [pdfPath]);

  const zoom = (direction: 1 | -1) => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    const current = viewer.currentScale;
    const next = direction > 0
      ? ZOOM_STEPS.find(s => s > current + 0.001) ?? ZOOM_STEPS[ZOOM_STEPS.length - 1]
      : [...ZOOM_STEPS].reverse().find(s => s < current - 0.001) ?? ZOOM_STEPS[0];
    viewer.currentScale = next;
  };

  const fitWidth = () => {
    if (viewerRef.current) viewerRef.current.currentScaleValue = 'page-width';
  };

  return (
    <div className="pdfjs-viewer">
      <div className="pdfjs-toolbar" role="toolbar" aria-label="PDF view">
        <button onClick={() => zoom(-1)} title="Zoom out" aria-label="Zoom out">−</button>
        <span className="pdfjs-zoom" aria-label="Zoom">{Math.round(scale * 100)}%</span>
        <button onClick={() => zoom(1)} title="Zoom in" aria-label="Zoom in">+</button>
        <button onClick={fitWidth} title="Fit the page width">Fit width</button>
        {pageCount > 0 && (
          <span className="pdfjs-page" aria-label="Page">{page} / {pageCount}</span>
        )}
      </div>
      <div className="pdfjs-area">
        <div
          ref={containerRef}
          className="pdfjs-container"
          role="document"
          aria-label={label}
          data-src={pdfUrl}
          data-shown={shownPath === pdfPath ? 'true' : 'false'}
          tabIndex={0}
        >
          <div ref={viewerElementRef} className="pdfViewer" />
        </div>
        {error && <div className="pdfjs-error">Couldn't show the PDF: {error}</div>}
      </div>
    </div>
  );
};
