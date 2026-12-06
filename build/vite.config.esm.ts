/**
 * Vite configuration for ESM build (tree-shakeable)
 * Output: dist/esm/
 */

import { defineConfig } from 'vite'
import { resolve } from 'path'
import { declarations } from './declarations'

export default defineConfig({
  plugins: [declarations()],
  build: {
    lib: {
      entry: resolve(__dirname, '../src/lib/index.ts'),
      formats: ['es']
    },
    outDir: resolve(__dirname, '../dist/esm'),
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    rollupOptions: {
      external: ['pako', 'ts-md5'],
      output: {
        format: 'es',
        preserveModules: true,
        preserveModulesRoot: 'src/lib',
        entryFileNames: '[name].js',
        exports: 'named'
      }
    }
  }
})
