import { describe, it, expect } from 'vitest'
import { resolveDatabaseUrl } from '../src/config.mjs'

describe('resolveDatabaseUrl', () => {
  it('uses DATABASE_URL when DB_TARGET is unset', () => {
    expect(resolveDatabaseUrl({ DATABASE_URL: 'a', DATABASE_URL_MAIN: 'm' })).toEqual({ url: 'a', source: 'DATABASE_URL' })
  })

  it('follows DB_TARGET like the website', () => {
    expect(resolveDatabaseUrl({ DB_TARGET: 'main', DATABASE_URL_MAIN: 'm', DATABASE_URL: 'a' }).url).toBe('m')
    expect(resolveDatabaseUrl({ DB_TARGET: 'dev', DATABASE_URL_DEV: 'd', DATABASE_URL_MAIN: 'm' }).url).toBe('d')
    expect(resolveDatabaseUrl({ DB_TARGET: 'dev', DATABASE_URL_MAIN: 'm' }).error).toMatch(/DATABASE_URL_DEV is not set/)
    expect(resolveDatabaseUrl({ DB_TARGET: 'prod' }).error).toMatch(/must be "main" or "dev"/)
  })

  it('accepts a lone DATABASE_URL_MAIN or _DEV', () => {
    expect(resolveDatabaseUrl({ DATABASE_URL_MAIN: 'm' })).toEqual({ url: 'm', source: 'DATABASE_URL_MAIN' })
    expect(resolveDatabaseUrl({ DATABASE_URL_DEV: 'd' })).toEqual({ url: 'd', source: 'DATABASE_URL_DEV' })
  })

  it('refuses to guess between main and dev', () => {
    const r = resolveDatabaseUrl({ DATABASE_URL_MAIN: 'm', DATABASE_URL_DEV: 'd' })
    expect(r.url).toBe('')
    expect(r.error).toMatch(/set DB_TARGET/)
  })

  it('reports nothing configured', () => {
    expect(resolveDatabaseUrl({}).error).toMatch(/DATABASE_URL is required/)
  })
})
