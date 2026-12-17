import Database from 'better-sqlite3'
import path from 'node:path'
import { validateDatabase } from '../database/migrations.js'
import { enrollStoragePairing, inspectStoragePairing, isFreshStorage, recoverStoragePairing,
  type PairingIdentity } from './pairing.js'
import { openVerifiedDatabase, openVerifiedReadonlyDatabase } from '../database/runtime.js'
import { validateOrphanGenerationAnchor } from '../database/generation.js'

/** Verify the relationship before opening or migrating the application database. */
export type StartupPairingDetails = { state: 'new' | 'pending' | 'paired'; identity?: PairingIdentity }

export async function inspectStartupPairingDetails(vault: string, data: string, migrations: string): Promise<StartupPairingDetails> {
  const filename = path.join(data, 'nuvyn.db')
  const generationId = await validateOrphanGenerationAnchor(data)
  const probe = await openVerifiedReadonlyDatabase(filename, data).catch(async error => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as Error).message === 'Database file is missing') {
      if (await isFreshStorage(vault, data)) return undefined
    }
    throw error
  })
  if (!probe) return { state: 'new' }
  let state: Awaited<ReturnType<typeof inspectStoragePairing>>
  try {
    probe.pragma('trusted_schema = OFF')
    if (validateDatabase(probe, migrations) === 0) throw new Error('Incomplete database initialization')
    state = await inspectStoragePairing(probe, vault)
  } finally { probe.close() }
  if (state.state === 'incomplete') return { state: 'pending' }
  if (state.state !== 'paired' || !state.identity || generationId && state.identity.id !== generationId) {
    throw new Error('Storage pairing could not be verified')
  }
  return { state: 'paired', identity: state.identity }
}

export async function inspectStartupPairing(vault: string, data: string, migrations: string) {
  return (await inspectStartupPairingDetails(vault, data, migrations)).state
}

export async function resumeStartupPairing(vault: string, data: string) {
  const recovery = await openVerifiedDatabase(path.join(data, 'nuvyn.db'), data)
  try {
    recovery.pragma('trusted_schema = OFF')
    recovery.pragma('foreign_keys = ON')
    await recoverStoragePairing(recovery, vault, data)
    if ((await inspectStoragePairing(recovery, vault)).state !== 'paired') {
      throw new Error('Storage pairing could not be recovered')
    }
  } finally { recovery.close() }
}

export async function pairNewStorage(db: Database.Database, vault: string, data: string,
  identity?: PairingIdentity, checkpoint?: (step: 'journal-committed' | 'vault-published') => void | Promise<void>) {
  await enrollStoragePairing(db, vault, data, 'new-instance', checkpoint, undefined, identity)
}
