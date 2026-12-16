import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export function collectNotices(bundle, root) {
  const directories = new Set()
  function addPackage(id) {
    const marker = path.sep + 'node_modules' + path.sep
    const offset = id.lastIndexOf(marker)
    if (offset < 0) return
    const parts = id.slice(offset + marker.length).split(path.sep)
    const name = parts[0]?.startsWith('@') ? parts.slice(0, 2) : parts.slice(0, 1)
    if (name.length) directories.add(path.join(id.slice(0, offset + marker.length), ...name))
  }
  for (const chunk of Object.values(bundle)) {
    if (chunk.type === 'chunk') for (const id of Object.keys(chunk.modules)) addPackage(id)
  }
  for (const name of ['better-sqlite3', 'node-addon-api', 'electron']) directories.add(path.join(root, 'node_modules', name))
  const entries = []
  for (const directory of [...directories].sort()) {
    try {
      const manifest = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'))
      const files = readdirSync(directory).filter(name => /^(licen[cs]e|copying|notice)(\.(md|txt))?$/i.test(name))
      const texts = files.sort().map(name => readFileSync(path.join(directory, name), 'utf8'))
      entries.push(`${manifest.name} ${manifest.version} (${manifest.license ?? 'see package'})\n${texts.join('\n')}\n`)
    } catch { /* A virtual module may not have an installed package directory. */ }
  }
  return entries.join('\n--------------------\n\n')
}
