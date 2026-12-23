import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'path'

// Monaco ships its own copy of DOMPurify, which `npm audit` can't see and npm overrides don't reach.
// The build uses the patched package instead.
function monacoDompurify(): Plugin {
  return {
    name: 'monaco-dompurify',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (source !== './dompurify/dompurify.js' || !importer?.includes('monaco-editor')) return null
      return this.resolve('dompurify', importer, { skipSelf: true })
    },
  }
}

export default defineConfig({
  plugins: [react(), monacoDompurify()],
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    // The bundle includes Monaco (~3.5 MB, see src/renderer/monacoSetup.ts). It's loaded from disk by
    // the desktop app, so a large chunk is fine; the limit only keeps the warning for real surprises.
    chunkSizeWarningLimit: 5000,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src/renderer'),
    },
  },
})
