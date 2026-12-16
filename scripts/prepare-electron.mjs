import { access } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'

// Package on the target architecture using the locked Electron distribution.
if (!((process.platform === 'darwin' && process.arch === 'arm64')
  || (process.platform === 'win32' && process.arch === 'x64'))) {
  throw new Error('Packaging requires macOS ARM64 or Windows x64')
}
const require = createRequire(import.meta.url)
const executable = require('electron')
const dist = path.join(path.dirname(require.resolve('electron')), 'dist')
const relative = path.relative(dist, executable)
if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
  throw new Error('Electron must be installed in the project')
}
await access(executable)
