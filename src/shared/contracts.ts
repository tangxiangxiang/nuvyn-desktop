export type DisplayMode = 'system' | 'light' | 'dark'
export type BrandTheme = 'ink' | 'violet'
export type Appearance = { displayMode: DisplayMode; brand: BrandTheme }
export type RuntimeState = 'Starting' | 'Initializing' | 'Recovering' | 'Ready' | 'Stopping' | 'Failed'
export type AppInfo = { name: string; version: string }
export type ErrorCode = 'invalid-request' | 'unavailable' | 'storage-error' | 'timeout'
export type Result<T> = { ok: true; value: T } | { ok: false; error: { code: ErrorCode } }

export interface NuvynApi {
  app: {
    getInfo(): Promise<Result<AppInfo>>
    getRuntimeStatus(): Promise<Result<RuntimeState>>
  }
  appearance: {
    get(): Promise<Result<Appearance>>
    set(value: Appearance): Promise<Result<Appearance>>
  }
}

export function isAppearance(value: unknown): value is Appearance {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const item = value as Partial<Appearance>
  return Object.keys(item).length === 2 && Object.hasOwn(item, 'displayMode') && Object.hasOwn(item, 'brand')
    && (item.displayMode === 'system' || item.displayMode === 'light' || item.displayMode === 'dark')
    && (item.brand === 'ink' || item.brand === 'violet')
}

export type BackendRequest =
  | { id: string; kind: 'appearance.get' }
  | { id: string; kind: 'appearance.set'; value: Appearance }
export type BackendCommand = BackendRequest | { kind: 'stop' } | { kind: 'heartbeat' }
export type BackendMessage =
  | { kind: 'state'; state: RuntimeState }
  | { kind: 'response'; id: string; result: Result<Appearance> }
  | { kind: 'stopped' }
