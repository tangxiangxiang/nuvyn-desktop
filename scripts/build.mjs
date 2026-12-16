import { build } from 'esbuild'
import { cp, mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'out')
const mode = process.argv[2]
const common = { bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron', 'better-sqlite3'] }
if (mode === 'backend') {
  await rm(out, { recursive: true, force: true })
  await mkdir(path.join(out, 'migrations'), { recursive: true })
  await cp(path.join(root, 'NOTICE'), path.join(out, 'NOTICE'))
  await build({ ...common, entryPoints: [path.join(root, 'src/backend/worker.ts')], outfile: path.join(out, 'backend.cjs') })
  const source = path.join(root, 'src/backend/database/migrations')
  for (const name of await readdir(source)) {
    if (/^\d{4}_.+\.sql$/.test(name)) await cp(path.join(source, name), path.join(out, 'migrations', name))
  }
} else if (mode === 'electron') {
  await build({ ...common, entryPoints: [path.join(root, 'src/main/index.ts')], outfile: path.join(out, 'main.cjs') })
  await build({ ...common, entryPoints: [path.join(root, 'src/preload/index.ts')], outfile: path.join(out, 'preload.cjs') })
} else throw new Error('Expected backend or electron')
