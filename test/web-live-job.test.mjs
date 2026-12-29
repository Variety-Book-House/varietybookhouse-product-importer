import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtemp, writeFile, readFile, rm, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

// the scan runs inside the /api/start-job request and saves its own in-memory state after every
// image; edits made through other endpoints meanwhile must land on that same state, not be overwritten
const gate = { midRun: null, release: null, stopSeen: null }

vi.mock('../src/pipeline.mjs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    orchestrate: vi.fn(async ({ state }) => {
      state.books['t:alpha'] = { key: 't:alpha', title: 'ALPHA', status: 'needs_review', candidates: [], sortIndex: 0 }
      state.save()
      gate.midRun()
      await new Promise((resolve) => { gate.release = resolve })
      gate.stopSeen = Boolean(state.stopRequested)
      state.save()
      return { processed: 1, failed: 0 }
    }),
  }
})

const { startServer } = await import('../src/web.mjs')

describe('web.mjs while a job is running', () => {
  let server
  let base
  let jobDir
  let folder

  beforeAll(async () => {
    jobDir = await mkdtemp(path.join(tmpdir(), 'bsi-live-job-'))
    folder = path.join(jobDir, 'scans')
    await mkdir(folder)
    await writeFile(path.join(folder, 'a.jpg'), 'x')
    server = await startServer({
      port: 0,
      jobDir: path.join(jobDir, 'job'),
      checks: {
        ocr: async () => ({ ok: true }),
        db: async () => ({ ok: true }),
        r2: () => ({ ok: true }),
        llm: () => ({ ok: false }),
      },
    })
    base = `http://127.0.0.1:${server.address().port}`
  })

  afterAll(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await rm(jobDir, { recursive: true, force: true })
  })

  it('keeps a pick made mid-scan and honours stop', async () => {
    const reached = new Promise((resolve) => { gate.midRun = resolve })
    const started = fetch(`${base}/api/start-job`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder }),
    })
    await reached

    const confirm = await fetch(`${base}/api/book/${encodeURIComponent('t:alpha')}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ productId: 'prod-1' }),
    })
    expect(confirm.status).toBe(200)

    const stop = await fetch(`${base}/api/stop-job`, { method: 'POST' })
    expect(await stop.json()).toMatchObject({ ok: true, stopped: true })

    gate.release()
    expect((await started).status).toBe(200)

    const saved = JSON.parse(await readFile(path.join(jobDir, 'job', 'state.json'), 'utf8'))
    expect(saved.books['t:alpha'].chosenProductId).toBe('prod-1')
    expect(saved.books['t:alpha'].status).toBe('matched')
    expect(gate.stopSeen).toBe(true)
  })

  it('stop with no job running is a no-op', async () => {
    const stop = await fetch(`${base}/api/stop-job`, { method: 'POST' })
    expect(await stop.json()).toMatchObject({ ok: true, stopped: false })
  })
})
