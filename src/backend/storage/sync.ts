import { open } from 'node:fs/promises'
import path from 'node:path'

export async function syncParentDirectoryBestEffort(target: string) {
  const directory = await open(path.dirname(target), 'r').catch(() => undefined)
  if (!directory) return
  try { await directory.sync() } catch { /* Directory fsync is not supported everywhere. */ }
  finally { await directory.close() }
}
