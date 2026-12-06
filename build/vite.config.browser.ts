/**
 * Vite configuration for browser modules and classic scripts
 * Output: dist/browser/
 */

import { defineConfig } from 'vite'
import { resolve } from 'path'
import { declarations } from './declarations'

export default defineConfig({
  plugins: [declarations()],

  build: {
    lib: {
      entry: resolve(__dirname, '../src/lib/index.ts'),
      name: 'Trzsz2',
      formats: ['es', 'iife'],
      fileName: format => format === 'es' ? 'trzsz2.mjs' : 'trzsz2.js'
    },
    outDir: resolve(__dirname, '../dist/browser'),
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    rollupOptions: {
      output: {
        name: 'Trzsz2',
        exports: 'named'
      }
    }
  }
})
