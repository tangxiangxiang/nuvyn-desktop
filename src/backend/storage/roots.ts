import path from 'node:path'
import { requireMigration } from './errors.js'

export function separateRoots(a: string, b: string) {
  function within(root: string, candidate: string) {
    const relative = path.relative(root, candidate)
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
  }
  requireMigration(!within(a, b) && !within(b, a), 'overlapping-storage')
}
