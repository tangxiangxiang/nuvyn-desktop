import { createHash } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'

export function cutoverSlot(target: string) {
  const name = createHash('sha256').update(path.basename(target)).digest('hex').slice(0, 32)
  return path.join(path.dirname(target), '.nuvyn-restore-' + name)
}

async function optionalStat(target: string) {
  return lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

/** Never open a store while an upstream cutover is pending. */
export async function assertNoPendingCutover(target: string) {
  const resolved = path.resolve(target)
  const parent = await realpath(path.dirname(resolved)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  const roots = new Set([resolved, ...(parent ? [path.join(parent, path.basename(resolved))] : [])])
  if (parent && process.platform === 'darwin' && /^(vault|data)$/i.test(path.basename(resolved))) {
    roots.add(path.join(parent, path.basename(resolved).toLowerCase()))
  }
  for (const root of roots) {
    const slot = cutoverSlot(root)
    const stat = await optionalStat(slot)
    if (!stat) continue
    if (!stat.isDirectory() || stat.isSymbolicLink() || await optionalStat(path.join(slot, 'pending'))) {
      throw new Error('Storage recovery is required')
    }
  }
}
