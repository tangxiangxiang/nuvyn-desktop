/// <reference types="vite/client" />
import type { NuvynApi } from '../shared/contracts'

declare global {
  interface Window { nuvyn: NuvynApi }
}
