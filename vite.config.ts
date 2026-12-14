import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'path'

export default defineConfig({
  base: '/',
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return;
          if (id.includes('/react/') || id.includes('/react-dom/') || id.includes('/scheduler/')) {
            return 'react-vendor';
          }
          if (id.includes('/react-router')) {
            return 'router-vendor';
          }
          if (id.includes('/motion/') || id.includes('/framer-motion/')) {
            return 'motion-vendor';
          }
          if (id.includes('/@supabase/')) {
            return 'supabase-vendor';
          }
          if (id.includes('/xlsx/')) {
            return 'xlsx-vendor';
          }
          if (id.includes('/pdfjs-dist/')) {
            return 'pdfjs-vendor';
          }
          if (id.includes('/pdf-lib/') || id.includes('/jspdf/')) {
            return 'pdf-gen-vendor';
          }
          if (id.includes('/recharts/') || id.includes('/d3-')) {
            return 'charts-vendor';
          }
          if (id.includes('/tesseract.js/')) {
            return 'ocr-vendor';
          }
        },
      },
    },
  },
})
