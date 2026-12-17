import { randomBytes, scrypt } from 'node:crypto'
import type { Database } from 'better-sqlite3'

// Match the upstream scrypt v1 password format. The randomly generated secret
// is never stored or exposed, and Desktop has no password authentication API.
async function createUnusablePasswordHash(): Promise<string> {
  const entropy = randomBytes(48)
  const password = Buffer.from(entropy.toString('base64url'), 'utf8')
  entropy.fill(0)
  const salt = randomBytes(16)
  try {
    const key = await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },
        (error, derived) => error ? reject(error) : resolve(derived))
    })
    try { return `scrypt$v1$N=32768,r=8,p=1$${salt.toString('base64url')}$${key.toString('base64url')}` }
    finally { key.fill(0) }
  } finally { password.fill(0) }
}

/** Preserve the upstream owner ID used by business records and Vault paths. */
export async function ensureLocalOwner(db: Database, create: boolean, allowInitializationResume = false): Promise<number> {
  const readOwner = () => db.prepare(`
    SELECT u.id FROM auth_instance ai JOIN users u ON u.id = ai.owner_user_id
    WHERE ai.id = 1 AND u.disabled = 0
  `).pluck().get() as number | undefined

  if (!create) {
    const id = readOwner()
    if (id === undefined) throw new Error('Local owner is missing or disabled')
    return id
  }

  if (allowInitializationResume) {
    const existing = readOwner()
    if (existing !== undefined) {
      const users = db.prepare('SELECT count(*) FROM users').pluck().get() as number
      const instances = db.prepare('SELECT count(*) FROM auth_instance').pluck().get() as number
      const sessions = db.prepare('SELECT count(*) FROM auth_sessions').pluck().get() as number
      if (users === 1 && instances === 1 && sessions === 0) return existing
      throw new Error('Initialization owner state is inconsistent')
    }
  }

  const passwordHash = await createUnusablePasswordHash()
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM users LIMIT 1').get() || db.prepare('SELECT 1 FROM auth_instance LIMIT 1').get()) {
      throw new Error('Refusing to replace an existing local owner')
    }
    const now = Date.now()
    const user = db.prepare(`
      INSERT INTO users (username, username_normalized, password_hash, disabled, created_at, updated_at)
      VALUES ('owner', 'owner', ?, 0, ?, ?)
    `).run(passwordHash, now, now)
    const id = Number(user.lastInsertRowid)
    db.prepare('INSERT INTO auth_instance (id, owner_user_id, created_at, updated_at) VALUES (1, ?, ?, ?)')
      .run(id, now, now)
    return id
  }).immediate()
}
