// Bundles pdf.js and its worker with the app, like monacoSetup.ts does for the editor, so the preview
// works offline and without loading anything from file:// or the web.
import * as pdfjs from 'pdfjs-dist';
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker';

pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker();
// pdf_viewer.mjs reads the library from this global when it loads, so import this module before it
(globalThis as any).pdfjsLib = pdfjs;

export { pdfjs };
