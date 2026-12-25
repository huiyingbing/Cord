import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    define: { __RELEASE_DIR__: JSON.stringify(process.env['CORD_RELEASE_DIR'] ?? resolve('release')) },
    build: {
      externalizeDeps: true,
      rollupOptions: { input: { index: resolve('app/main/index.ts') } }
    }
  },
  preload: {
    build: {
      externalizeDeps: false,
      rollupOptions: {
        input: { index: resolve('app/preload/index.ts') },
        external: ['electron'],
        output: { format: 'cjs', entryFileNames: '[name].cjs' }
      }
    }
  },
  renderer: {
    root: resolve('app/renderer'),
    build: {
      rollupOptions: { input: { index: resolve('app/renderer/index.html') } }
    },
    plugins: [react()]
  }
})
