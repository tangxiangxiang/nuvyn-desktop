import { _electron as electron, expect } from '@playwright/test'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const packaged = process.argv.includes('--packaged')
const crash = process.argv.includes('--crash')
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

async function waitForWriterExit(root) {
  const records = ['data', 'vault'].map(name => path.join(root, 'instance', name, '.nuvyn', 'vault-writer.json'))
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    const active = await Promise.all(records.map(async record => {
      let owner
      try { owner = JSON.parse(await readFile(record, 'utf8')) }
      catch (error) { if (error.code === 'ENOENT') return false; throw error }
      if (!Number.isSafeInteger(owner.pid) || owner.pid <= 0) throw new Error('Invalid writer record')
      try { process.kill(owner.pid, 0); return true }
      catch (error) { if (error.code === 'ESRCH') return false; throw error }
    }))
    if (!active.some(Boolean)) return
    await delay(500)
  }
  throw new Error('Storage writer did not exit after the main process stopped')
}

async function packagedExecutable() {
  if (process.env.NUVYN_PACKAGED_APP) return path.resolve(process.env.NUVYN_PACKAGED_APP)
  const dirs = await readdir('release')
  if (process.platform === 'darwin') {
    const dir = dirs.find(name => name.startsWith('mac') && !name.endsWith('.yml'))
    if (dir) return path.resolve('release', dir, 'Nuvyn Desktop.app/Contents/MacOS/Nuvyn Desktop')
  }
  if (process.platform === 'win32') {
    const dir = dirs.find(name => name.startsWith('win') && name.endsWith('unpacked'))
    if (dir) return path.resolve('release', dir, 'Nuvyn Desktop.exe')
  }
  throw new Error('No packaged application found')
}
const executablePath = packaged ? await packagedExecutable() : require('electron')
const root = await mkdtemp(path.join(tmpdir(), 'Nuvyn Desktop 桌面 smoke '))
let instance
try {
  const appArgs = [...(packaged ? [] : ['.']), '--smoke-test', '--smoke-user-data=' + root]
  async function launch() {
    instance = await electron.launch({
      executablePath,
      args: appArgs,
      timeout: 120_000,
    })
    const page = await instance.firstWindow()
    await expect(page.getByRole('button', { name: '设置', exact: true })).toBeVisible({ timeout: 120_000 })
    await page.getByRole('button', { name: '设置', exact: true }).click()
    return page
  }
  let page = await launch()
  await new Promise((resolve, reject) => {
    const duplicate = spawn(executablePath, appArgs, { stdio: 'ignore' })
    const timeout = setTimeout(() => {
      duplicate.kill()
      reject(new Error('Duplicate instance did not exit'))
    }, 20_000)
    duplicate.once('error', error => { clearTimeout(timeout); reject(error) })
    duplicate.once('exit', code => {
      clearTimeout(timeout)
      if (code === 0) resolve()
      else reject(new Error('Duplicate instance exited unexpectedly'))
    })
  })
  await page.getByText('深色', { exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
  await page.getByText('Violet', { exact: true }).click()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.brandTheme)).toBe('violet')
  if (crash) {
    const process = instance.process()
    const exited = new Promise(resolve => process.once('exit', resolve))
    if (!process.kill('SIGKILL')) throw new Error('Could not stop the test application')
    await exited
    await instance.close().catch(() => {})
    instance = undefined
    await waitForWriterExit(root)
  } else {
    await instance.close()
    instance = undefined
  }
  const keyPath = path.join(root, 'instance', 'data', '.nuvyn-master-key')
  const key = await readFile(keyPath, 'utf8')
  page = await launch()
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark')
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.brandTheme)).toBe('violet')
  await instance.close()
  instance = undefined
  if (key !== await readFile(keyPath, 'utf8')) throw new Error('Master key changed')
  console.log(`${packaged ? 'Packaged Electron' : 'Electron'} smoke passed${crash ? ' after abrupt termination' : ''}`)
} finally {
  await instance?.close().catch(() => {})
  await rm(root, { recursive: true, force: true })
}
