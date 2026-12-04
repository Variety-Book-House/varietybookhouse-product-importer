import { describe, it, expect, beforeEach, vi } from 'vitest'

process.env.DATABASE_URL = 'postgres://test/none'

const queries = []
let failOn = null

const client = {
  query: vi.fn(async (sql, params) => {
    queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params })
    if (failOn && failOn.test(sql)) throw new Error('boom')
    if (/INSERT INTO products/.test(sql)) return { rows: [{ id: 'prod-1' }] }
    if (/INSERT INTO authors/.test(sql)) return { rows: [{ id: `author:${params[0]}` }] }
    return { rows: [] }
  }),
  release: vi.fn(),
}

vi.mock('pg', () => ({
  default: { Pool: vi.fn(() => ({ connect: async () => client, end: async () => {} })) },
}))

const { createProduct, splitAuthors } = await import('../src/db.mjs')

beforeEach(() => {
  queries.length = 0
  failOn = null
  client.release.mockClear()
})

describe('splitAuthors', () => {
  it('splits on commas, trims, drops blanks and duplicates, keeps order', () => {
    expect(splitAuthors(' Ann A,Bob B, ,Ann A ')).toEqual(['Ann A', 'Bob B'])
  })

  it('returns [] for empty or non-string input', () => {
    expect(splitAuthors('')).toEqual([])
    expect(splitAuthors(undefined)).toEqual([])
    expect(splitAuthors(null)).toEqual([])
  })
})

describe('createProduct', () => {
  it('writes the product without a products.author column, then links authors, in one transaction', async () => {
    const id = await createProduct({
      title: 'T',
      author: 'Ann A, Bob B',
      mrp: 250,
      isbn: '9781234567897',
      genres: ['Fiction'],
    })

    expect(id).toBe('prod-1')
    const sqls = queries.map((q) => q.sql)
    expect(sqls[0]).toBe('BEGIN')
    expect(sqls.at(-1)).toBe('COMMIT')

    const insert = queries.find((q) => q.sql.startsWith('INSERT INTO products'))
    expect(insert.sql).not.toMatch(/\bauthor\b/)
    expect(insert.params).toEqual(['T', 250, '9781234567897', [], [], ['Fiction']])

    // genres first, then the product, then authors — all before COMMIT
    expect(sqls.findIndex((s) => s.startsWith('INSERT INTO genres'))).toBeLessThan(
      sqls.findIndex((s) => s.startsWith('INSERT INTO products')),
    )

    const links = queries.filter((q) => q.sql.startsWith('INSERT INTO product_authors'))
    expect(links.map((l) => l.params)).toEqual([
      ['prod-1', 'author:Ann A', 0],
      ['prod-1', 'author:Bob B', 1],
    ])
    expect(client.release).toHaveBeenCalledTimes(1)
  })

  it('creates no author rows when the author is blank', async () => {
    await createProduct({ title: 'T', author: '', mrp: 100, genres: [] })
    expect(queries.some((q) => /authors|product_authors/.test(q.sql))).toBe(false)
  })

  it('rolls back and rethrows when linking authors fails', async () => {
    failOn = /INSERT INTO product_authors/
    await expect(createProduct({ title: 'T', author: 'Ann A', mrp: 100 })).rejects.toThrow('boom')
    const sqls = queries.map((q) => q.sql)
    expect(sqls).toContain('ROLLBACK')
    expect(sqls).not.toContain('COMMIT')
    expect(client.release).toHaveBeenCalledTimes(1)
  })
})
