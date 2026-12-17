import { lstat, mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'

export type StoragePaths = {
  root: string; instance: string; data: string; vault: string; backups: string; logs: string
}

export function storagePaths(userData: string): StoragePaths {
  if (!path.isAbsolute(userData)) throw new Error('Absolute user data path required')
  const instance = path.join(userData, 'instance')
  return {
    root: userData, instance, data: path.join(instance, 'data'), vault: path.join(instance, 'vault'),
    backups: path.join(userData, 'backups'), logs: path.join(userData, 'logs'),
  }
}

export async function prepareStorage(userData: string) {
  const paths = storagePaths(userData)
  await mkdir(userData, { recursive: true, mode: 0o700 })
  const userDataStat = await lstat(userData)
  if (!userDataStat.isDirectory() || userDataStat.isSymbolicLink()) throw new Error('Unsafe storage directory')
  const root = await realpath(userData)
  for (const dir of [paths.instance, paths.data, paths.vault, paths.backups, paths.logs]) {
    await mkdir(dir, { recursive: true, mode: 0o700 })
    const stat = await lstat(dir)
    const actual = await realpath(dir)
    const relative = path.relative(root, actual)
    if (!stat.isDirectory() || stat.isSymbolicLink() || !relative || relative.startsWith('..') || path.isAbsolute(relative)) {
      throw new Error('Unsafe storage directory')
    }
  }
  return paths
}
