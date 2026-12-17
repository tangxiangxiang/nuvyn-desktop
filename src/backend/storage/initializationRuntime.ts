import { lstat, rename } from 'node:fs/promises'
import path from 'node:path'
import type { Database } from 'better-sqlite3'
import { openDatabase } from '../database/runtime.js'
import { ensureLocalOwner } from '../security/localOwner.js'
import { loadMasterKey } from './masterKey.js'
import { inspectStoragePairing, recoverStoragePairing } from './pairing.js'
import { pairNewStorage } from './startupPairing.js'
import { syncParentDirectoryBestEffort } from './sync.js'
import { cleanupInitializationIntent, initializationCheckpoint, stagingDatabaseFilename,
  validateInitializationIntent, type InitializationIntent } from './initialization.js'
import type { StoragePaths } from './layout.js'
import { assertInitializationGenerationAnchor, removeInitializationGenerationAnchor } from '../database/generation.js'

const exists = async (filename: string) => Boolean(await lstat(filename).catch(error => {
  if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
  throw error
}))

export async function completeNewInstanceInitialization(paths: StoragePaths, migrations: string, initialIntent: InitializationIntent,
  options: { onLegacyKeyUnbound?: () => void | Promise<void>; onMigrationComplete?: (db: Database) => void | Promise<void> } = {}) {
  const intent = await validateInitializationIntent(paths, initialIntent)
  const id = intent.identity.id
  const finalDatabase = path.join(paths.data, 'nuvyn.db')
  const stagingDatabase = stagingDatabaseFilename(paths.data, intent.identity)
  const finalExists = await exists(finalDatabase)
  const stageExists = await exists(stagingDatabase)
  if (finalExists && stageExists) throw new Error('Initialization recovery required')

  let key: Buffer | undefined
  let db: Database | undefined
  try {
    key = await loadMasterKey(paths.data, {
      instanceId: id,
      allowCreate: true,
      requireBound: true,
      checkpoint: step => initializationCheckpoint(step),
      onLegacyUnbound: options.onLegacyKeyUnbound,
    })
    db = await openDatabase(paths.data, paths.backups, migrations, {
      filename: finalExists ? finalDatabase : stagingDatabase,
      initializeEmpty: true,
      initializationId: id,
      checkpoint: (step, version) => {
        if (step === 'sqlite-created') initializationCheckpoint('sqlite-created')
        else if (step === 'initial-schema-committed') initializationCheckpoint('initial-schema-committed', version)
        else initializationCheckpoint('migration-committed', version)
      },
    })
    await options.onMigrationComplete?.(db)
    await ensureLocalOwner(db, true, true)
    initializationCheckpoint('owner-initialized')

    const checkpoint = (step: 'journal-committed' | 'vault-published') =>
      initializationCheckpoint(step === 'journal-committed' ? 'pairing-intent-committed' : 'vault-identity-published')
    const pairing = await inspectStoragePairing(db, paths.vault)
    if (pairing.state === 'unpaired') await pairNewStorage(db, paths.vault, paths.data, intent.identity, checkpoint)
    else if (pairing.state === 'incomplete') await recoverStoragePairing(db, paths.vault, paths.data, checkpoint)
    else if (pairing.state !== 'paired' || pairing.identity?.id !== id
      || pairing.identity.origin !== 'new-instance') throw new Error('Initialization pairing identity mismatch')
    const complete = await inspectStoragePairing(db, paths.vault)
    if (complete.state !== 'paired' || complete.identity?.id !== id || complete.identity.origin !== 'new-instance') {
      throw new Error('Initialization pairing could not be verified')
    }
    initializationCheckpoint('pairing-complete')
    db.close(); db = undefined

    await validateInitializationIntent(paths, intent)
    if (!finalExists) {
      if (await exists(finalDatabase)) throw new Error('Initialization recovery required')
      await rename(stagingDatabase, finalDatabase)
      await syncParentDirectoryBestEffort(finalDatabase)
      initializationCheckpoint('database-published')
    }
    await assertInitializationGenerationAnchor(paths.data, id, finalDatabase)
    db = await openDatabase(paths.data, paths.backups, migrations)
    const verified = await inspectStoragePairing(db, paths.vault)
    if (verified.state !== 'paired' || verified.identity?.id !== id || verified.identity.origin !== 'new-instance') {
      throw new Error('Initialization pairing could not be verified')
    }
    await ensureLocalOwner(db, false)
    await options.onMigrationComplete?.(db)
    await cleanupInitializationIntent(paths, intent)
    await removeInitializationGenerationAnchor(paths.data, id, finalDatabase)
    return { key, db }
  } catch (error) {
    if (db?.open) db.close()
    key?.fill(0)
    throw error
  }
}
