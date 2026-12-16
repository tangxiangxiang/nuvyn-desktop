import type { Database } from 'better-sqlite3'
import { isAppearance, type Appearance } from '../shared/contracts.js'

const MODE = 'nuvyn.theme'
const BRAND = 'nuvyn.appearance.brand'

export class AppearanceService {
  constructor(private readonly db: Database) {}

  get(): Appearance {
    const read = this.db.prepare('SELECT value FROM settings WHERE key = ?').pluck()
    const displayMode = read.get(MODE) ?? 'system'
    const brand = read.get(BRAND) ?? 'ink'
    const value = { displayMode, brand }
    if (!isAppearance(value)) throw new Error('Invalid stored appearance')
    return value
  }

  set(value: unknown): Appearance {
    if (!isAppearance(value)) throw new TypeError('Invalid appearance')
    const write = this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    this.db.transaction(() => {
      write.run(MODE, value.displayMode)
      write.run(BRAND, value.brand)
    })()
    return this.get()
  }
}
