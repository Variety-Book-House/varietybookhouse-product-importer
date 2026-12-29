import { describe, it, expect, beforeEach, vi } from 'vitest'

// products.author no longer exists; authors live in `authors` + `product_authors`.
// A recording fake of pg lets us check the exact SQL createProduct sends.
const calls = []
let authorsByLowerName = new Map()
let failOn = null

const client = {
  query: vi.fn(async (sql, params = []) => {
    calls.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params })
    if (failOn && String(sql).includes(failOn)) throw new Error('boom')
    if (/INSERT INTO products/.test(sql)) return { rows: [{ id: 'prod-uuid' }] }
    if (/SELECT id FROM authors/.test(sql)) {
      const hit = authorsByLowerName.get(String(params[0]).toLowerCase())
      return { rows: hit ? [{ id: hit }] : [] }
    }
    if (/INSERT INTO authors/.test(sql)) {
      const id = `author-${params[0]}`
      authorsByLowerName.set(String(params[0]).toLowerCase(), id)
      return { rows: [{ id }] }
    }
    return { rows: [] }
  }),
  release: vi.fn(),
}

vi.mock('pg', () => ({
  default: { Pool: class { connect() { return Promise.resolve(client) } async query() { return { rows: [] } } async end() {} } },
}))

process.env.DATABASE_URL = 'postgres://fake'
const { createProduct, splitAuthors } = await import('../src/db.mjs')

const sqls = () => calls.map((c) => c.sql)

describe('splitAuthors', () => {
  it('splits on commas, trims, collapses spaces and drops duplicates and blanks', () => {
    expect(splitAuthors('J K  Rowling,  Mary GrandPré , ,j k rowling')).toEqual(['J K Rowling', 'Mary GrandPré'])
    expect(splitAuthors('')).toEqual([])
    expect(splitAuthors(null)).toEqual([])
  })
})

describe('createProduct', () => {
  beforeEach(() => {
    calls.length = 0
    authorsByLowerName = new Map()
    failOn = null
    client.release.mockClear()
  })

  it('inserts the product without an author column, then links authors in order', async () => {
    const id = await createProduct({ title: 'Dune', author: 'Frank Herbert, Brian', mrp: 250, isbn: '', genres: ['SciFi'] })
    expect(id).toBe('prod-uuid')

    const insert = calls.find((c) => /INSERT INTO products/.test(c.sql))
    expect(insert.sql).not.toMatch(/\bauthor\b/)
    expect(insert.params[0]).toBe('Dune')
    expect(insert.params[1]).toBe(250)
    expect(insert.params[2]).toBeNull() // empty ISBN stored as NULL

    const links = calls.filter((c) => /INSERT INTO product_authors/.test(c.sql))
    expect(links.map((l) => l.params)).toEqual([
      ['prod-uuid', 'author-Frank Herbert', 0],
      ['prod-uuid', 'author-Brian', 1],
    ])
    expect(sqls()[0]).toBe('BEGIN')
    expect(sqls().at(-1)).toBe('COMMIT')
    expect(client.release).toHaveBeenCalledTimes(1)
  })

  it('reuses an existing author case-insensitively instead of creating a duplicate', async () => {
    authorsByLowerName.set('frank herbert', 'existing-id')
    await createProduct({ title: 'Dune', author: 'FRANK HERBERT', mrp: 250 })
    expect(calls.some((c) => /INSERT INTO authors/.test(c.sql))).toBe(false)
    const link = calls.find((c) => /INSERT INTO product_authors/.test(c.sql))
    expect(link.params).toEqual(['prod-uuid', 'existing-id', 0])
  })

  it('creates a product with no authors when none are given', async () => {
    await createProduct({ title: 'Anon', author: '', mrp: 100 })
    expect(calls.some((c) => /product_authors|INSERT INTO authors/.test(c.sql))).toBe(false)
  })

  it('rolls back and releases the connection when linking fails', async () => {
    failOn = 'INSERT INTO product_authors'
    await expect(createProduct({ title: 'X', author: 'A', mrp: 10 })).rejects.toThrow('boom')
    expect(sqls()).toContain('ROLLBACK')
    expect(sqls()).not.toContain('COMMIT')
    expect(client.release).toHaveBeenCalledTimes(1)
  })
})
