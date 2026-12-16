import Database from 'better-sqlite3'
import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { validateDatabase } from '../database/migrations.js'
import { enrollStoragePairing, inspectStoragePairing, isFreshStorage, recoverStoragePairing } from './pairing.js'

/** Verify the relationship before opening or migrating the application database. */
export async function inspectStartupPairing(vault: string, data: string, migrations: string) {
  const filename = path.join(data, 'nuvyn.db')
  const stat = await lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return undefined
    throw error
  })
  if (!stat) {
    if (await isFreshStorage(vault, data)) return 'new'
    // A crash may occur after key creation and before database creation.
    const vaultFiles = await readdir(vault)
    const dataFiles = await readdir(data)
    const vaultControl = await readdir(path.join(vault, '.nuvyn'))
    const dataControl = await readdir(path.join(data, '.nuvyn'))
    if (vaultFiles.every(name => name === '.nuvyn')
      && vaultControl.every(name => name === 'vault-writer.json')
      && dataControl.every(name => name === 'vault-writer.json')
      && dataFiles.every(name => ['.nuvyn', '.nuvyn-master-key', '.nuvyn-master-key.check'].includes(name))) return 'new'
    throw new Error('Unpaired storage requires recovery')
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw new Error('Unsafe database file')
  const probe = new Database(filename, { readonly: true, fileMustExist: true })
  let state: Awaited<ReturnType<typeof inspectStoragePairing>>
  try {
    probe.pragma('trusted_schema = OFF')
    if (validateDatabase(probe, migrations) === 0) throw new Error('Incomplete database initialization')
    state = await inspectStoragePairing(probe, vault)
  } finally { probe.close() }
  if (state.state === 'incomplete') return 'pending'
  if (state.state !== 'paired') throw new Error('Storage pairing could not be verified')
  return 'paired'
}

export async function resumeStartupPairing(vault: string, data: string) {
  const recovery = new Database(path.join(data, 'nuvyn.db'), { fileMustExist: true })
  try {
    recovery.pragma('trusted_schema = OFF')
    recovery.pragma('foreign_keys = ON')
    await recoverStoragePairing(recovery, vault, data)
    if ((await inspectStoragePairing(recovery, vault)).state !== 'paired') {
      throw new Error('Storage pairing could not be recovered')
    }
  } finally { recovery.close() }
}

export async function pairNewStorage(db: Database.Database, vault: string, data: string) {
  await enrollStoragePairing(db, vault, data, 'new-instance')
}
