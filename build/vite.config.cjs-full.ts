/**
 * Vite configuration for CommonJS full build (bundled)
 * Output: dist/cjs-full/
 */

import { defineConfig } from 'vite'
import { resolve } from 'path'
import { declarations } from './declarations'

export default defineConfig({
  plugins: [
    declarations(),
    {
      name: 'commonjs-package-scope',
      generateBundle () {
        this.emitFile({ type: 'asset', fileName: 'package.json', source: '{"type":"commonjs"}\n' })
      }
    }
  ],

  build: {
    lib: {
      entry: resolve(__dirname, '../src/lib/index.ts'),
      formats: ['cjs'],
      fileName: () => 'index.cjs'
    },
    outDir: resolve(__dirname, '../dist/cjs-full'),
    emptyOutDir: true,
    sourcemap: true,
    minify: false,
    rollupOptions: {
      output: {
        format: 'cjs',
        exports: 'named'
      }
    }
  }
})
