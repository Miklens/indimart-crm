import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

function swPrecacheManifestPlugin() {
  return {
    name: 'sw-precache-manifest',
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((fileName) => fileName.startsWith('assets/') && /\.(js|css)$/.test(fileName))
        .map((fileName) => `/${fileName}`);
      this.emitFile({
        type: 'asset',
        fileName: 'sw-precache.json',
        source: JSON.stringify({ generatedAt: Date.now(), assets }),
      });
    },
  };
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), swPrecacheManifestPlugin()],
  build: {
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) {
            return 'vendor-firebase';
          }
          if (id.includes('node_modules/chart.js') || id.includes('node_modules/react-chartjs-2')) {
            return 'vendor-charts';
          }
          if (id.includes('node_modules/exceljs')) {
            return 'vendor-excel';
          }
          if (id.includes('node_modules/jspdf')) {
            return 'vendor-jspdf';
          }
          if (id.includes('node_modules/html2pdf.js') || id.includes('node_modules/html2canvas')) {
            return 'vendor-html2pdf';
          }
          if (id.includes('node_modules/react') || id.includes('node_modules/lucide-react')) {
            return 'vendor-react';
          }
        },
      },
    },
  },
})
