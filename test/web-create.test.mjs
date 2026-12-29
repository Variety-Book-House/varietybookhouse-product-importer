import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const created = []
vi.mock('../src/db.mjs', async (importOriginal) => {
  const actual = await importOriginal()
  return {
    ...actual,
    createProduct: vi.fn(async (args) => {
      created.push(args)
      return '11111111-2222-3333-4444-555555555555'
    }),
    appendCatalogue: vi.fn(async () => ({})),
  }
})

const { startServer } = await import('../src/web.mjs')
const KEY = 't:alpha'

describe('POST /api/book/:key/create ("Create & use")', () => {
  let server
  let base
  let jobDir
  let stateFile

  const post = async (body) => {
    const res = await fetch(`${base}/api/book/${encodeURIComponent(KEY)}/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { status: res.status, data: await res.json() }
  }

  beforeAll(async () => {
    jobDir = await mkdtemp(path.join(tmpdir(), 'bsi-create-test-'))
    stateFile = path.join(jobDir, 'state.json')
    await writeFile(stateFile, JSON.stringify({
      folder: '/tmp/fake', dryRun: false, updatedAt: null, images: {},
      books: { [KEY]: { key: KEY, title: 'Alpha', status: 'needs_review', candidates: [], enrich: { genres: ['Fiction'] } } },
    }))
    server = await startServer({
      port: 0,
      jobDir,
      checks: { ocr: async () => ({ ok: true }), db: async () => ({ ok: true }), r2: () => ({ ok: true }), llm: () => ({ ok: false }) },
    })
    base = `http://127.0.0.1:${server.address().port}`
  })

  afterAll(async () => {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await rm(jobDir, { recursive: true, force: true })
  })

  it('requires a title and a whole-number MRP before touching the database', async () => {
    expect((await post({ title: '', mrp: 100 })).status).toBe(400)
    const missing = await post({ title: 'Alpha' })
    expect(missing.status).toBe(400)
    expect(missing.data.error).toMatch(/mrp is required/)
    expect((await post({ title: 'Alpha', mrp: '' })).status).toBe(400)
    expect((await post({ title: 'Alpha', mrp: '199.5' })).status).toBe(400)
    expect((await post({ title: 'Alpha', mrp: -5 })).status).toBe(400)
    expect(created).toHaveLength(0)
  })

  it('creates the product, uses it for the book and keeps it in state', async () => {
    const { status, data } = await post({ title: ' Alpha ', author: 'Jane Doe', mrp: '₹1,250', isbn: '9781234567897' })
    expect(status).toBe(200)
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ title: 'Alpha', author: 'Jane Doe', mrp: 1250, isbn: '9781234567897', genres: ['Fiction'] })
    expect(data.book.createdProductId).toBe('11111111-2222-3333-4444-555555555555')
    expect(data.book.status).toBe('created')

    const saved = JSON.parse(await readFile(stateFile, 'utf8'))
    expect(saved.books[KEY].createdProductId).toBe('11111111-2222-3333-4444-555555555555')
    expect(saved.books[KEY].status).toBe('created')
  })

  it('reports a database failure as a 502 and leaves the book untouched', async () => {
    const { createProduct } = await import('../src/db.mjs')
    createProduct.mockRejectedValueOnce(new Error('column "x" does not exist'))
    await writeFile(stateFile, JSON.stringify({
      folder: '/tmp/fake', dryRun: false, updatedAt: null, images: {},
      books: { [KEY]: { key: KEY, title: 'Alpha', status: 'needs_review', candidates: [] } },
    }))
    const { status, data } = await post({ title: 'Alpha', mrp: 100 })
    expect(status).toBe(502)
    expect(data.error).toMatch(/createProduct failed: column "x" does not exist/)
    const saved = JSON.parse(await readFile(stateFile, 'utf8'))
    expect(saved.books[KEY].createdProductId ?? null).toBeNull()
    expect(saved.books[KEY].status).toBe('needs_review')
  })
})
