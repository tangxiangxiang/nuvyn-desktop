import { defineConfig } from 'vite'
import { collectNotices } from './scripts/notices.mjs'
import vue from '@vitejs/plugin-vue'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(import.meta.url))
export default defineConfig({
  root: path.join(root, 'src/renderer'),
  publicDir: path.join(root, 'public'),
  base: './',
  plugins: [vue(), {
    name: 'bundled-license-notices',
    generateBundle(_options, bundle) {
      this.emitFile({ type: 'asset', fileName: 'third-party-notices.txt', source: collectNotices(bundle, root) })
    },
  }],
  build: { outDir: path.join(root, 'out/renderer'), emptyOutDir: false },
})
