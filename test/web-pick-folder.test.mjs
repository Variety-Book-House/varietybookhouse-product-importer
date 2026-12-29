import { describe, it, expect, afterEach } from 'vitest'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

const { startServer, pickFolderDialog } = await import('../src/web.mjs')

const checks = {
  ocr: async () => ({ ok: true }),
  db: async () => ({ ok: true }),
  r2: () => ({ ok: true }),
  llm: () => ({ ok: false }),
}

describe('POST /api/pick-folder', () => {
  let server
  let jobDir

  async function boot(pickFolder) {
    jobDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bsi-pick-test-'))
    server = await startServer({ port: 0, jobDir, checks, pickFolder })
    return `http://127.0.0.1:${server.address().port}`
  }

  afterEach(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    fs.rmSync(jobDir, { recursive: true, force: true })
  })

  it('returns the folder chosen in the dialog', async () => {
    const base = await boot(async () => '/Users/me/Scans')
    const res = await fetch(`${base}/api/pick-folder`, { method: 'POST' })
    expect(await res.json()).toEqual({ ok: true, folder: '/Users/me/Scans' })
  })

  it('reports cancelled when the dialog is dismissed', async () => {
    const base = await boot(async () => null)
    const res = await fetch(`${base}/api/pick-folder`, { method: 'POST' })
    expect(await res.json()).toEqual({ ok: true, cancelled: true })
  })
})

describe('pickFolderDialog', () => {
  const fake = (err, stdout = '', stderr = '') => (cmd, args, opts, cb) => cb(err, stdout, stderr)

  it('uses osascript on macOS and strips the trailing slash', async () => {
    let seen
    const run = (cmd, args, opts, cb) => { seen = cmd; cb(null, '/Users/me/Scans/\n', '') }
    expect(await pickFolderDialog({ run, platform: 'darwin' })).toBe('/Users/me/Scans')
    expect(seen).toBe('osascript')
  })

  it('keeps the filesystem root intact', async () => {
    expect(await pickFolderDialog({ run: fake(null, '/\n'), platform: 'darwin' })).toBe('/')
  })

  it('uses PowerShell on Windows and keeps a drive root intact', async () => {
    let seen
    const run = (cmd, args, opts, cb) => { seen = cmd; cb(null, 'C:\\\r\n', '') }
    expect(await pickFolderDialog({ run, platform: 'win32' })).toBe('C:\\')
    expect(seen).toBe('powershell')
    expect(await pickFolderDialog({ run: fake(null, 'D:\\Scans\\\r\n'), platform: 'win32' })).toBe('D:\\Scans')
  })

  it('treats a user cancel as null', async () => {
    const err = Object.assign(new Error('x'), { code: 1 })
    const run = fake(err, '', 'execution error: User canceled. (-128)')
    expect(await pickFolderDialog({ run, platform: 'darwin' })).toBeNull()
  })

  it('rejects with 501 when no dialog binary exists', async () => {
    const err = Object.assign(new Error('x'), { code: 'ENOENT' })
    await expect(pickFolderDialog({ run: fake(err), platform: 'linux' })).rejects.toMatchObject({ status: 501 })
  })
})
