import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { JobState } from '../src/state.mjs'
import { endProgress, getProgress, resetProgress, startProgress } from '../src/progress.mjs'

vi.mock('../src/db.mjs', () => ({
  commitBook: vi.fn(async () => ({ images: ['a'], thumbnails: ['b'] })),
  getProductImages: vi.fn(async () => ({ images: [], thumbnails: [] })),
  createProduct: vi.fn(async () => 'new-id'),
}))

vi.mock('../src/r2.mjs', () => ({
  putIfMissing: vi.fn(async () => {}),
  publicUrl: (key) => `https://r2.test/${key}`,
}))

vi.mock('../src/image.mjs', () => ({
  buildVariants: vi.fn(async () => ({ card: Buffer.from('card'), detail: Buffer.from('detail') })),
  safeName: (file) => String(file).replace(/\.[^.]+$/, ''),
  slugFromTitle: (title) => String(title || 'book').toLowerCase().replace(/\s+/g, '-'),
}))

const { commitConfirmed } = await import('../src/commit.mjs')
const { commitBook, getProductImages } = await import('../src/db.mjs')
const { putIfMissing } = await import('../src/r2.mjs')
const { mergeGenres, mergePairs } = await vi.importActual('../src/db.mjs')
const { duplicateImageReason } = await import('../src/dedupe.mjs')

const FRONT_SHA = 'a'.repeat(64)
const BACK_SHA = 'b'.repeat(64)
const SECOND_FRONT_SHA = 'c'.repeat(64)

async function makeState(jobDir) {
  const cropsDir = path.join(jobDir, 'crops')
  await mkdir(cropsDir, { recursive: true })
  for (const sha of [FRONT_SHA, BACK_SHA, SECOND_FRONT_SHA]) {
    await writeFile(path.join(cropsDir, `${sha}.jpg`), Buffer.from([0xff, 0xd8, 0xff]))
  }
  const state = new JobState(jobDir)
  state.reset('/tmp/books', false)
  state.addImage(FRONT_SHA, { file: 'dune-front.jpg', path: '/tmp/books/dune-front.jpg', status: 'ocr_done' })
  state.addImage(BACK_SHA, { file: 'dune-back.jpg', path: '/tmp/books/dune-back.jpg', status: 'ocr_done' })
  state.addImage(SECOND_FRONT_SHA, { file: 'neuromancer-front.jpg', path: '/tmp/books/neuromancer-front.jpg', status: 'ocr_done' })
  state.setBook('dune', {
    sortIndex: 0,
    title: 'Dune',
    front: FRONT_SHA,
    back: BACK_SHA,
    status: 'matched',
    chosenProductId: 'p-1',
  })
  state.setBook('neuromancer', {
    sortIndex: 1,
    title: 'Neuromancer',
    front: SECOND_FRONT_SHA,
    back: null,
    status: 'matched',
    chosenProductId: 'p-2',
  })
  state.setBook('skipped', { sortIndex: 2, title: 'Skipped', front: FRONT_SHA, status: 'needs_review' })
  return state
}

describe('commit.mjs progress', () => {
  let jobDir
  let log

  beforeEach(async () => {
    jobDir = await mkdtemp(path.join(tmpdir(), 'bsi-commit-test-'))
    resetProgress()
    vi.clearAllMocks()
    log = vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(async () => {
    log.mockRestore()
    vi.restoreAllMocks()
    resetProgress()
    await rm(jobDir, { recursive: true, force: true })
  })

  it('reports a commit progress bar that reaches 100% with a summary', async () => {
    const state = await makeState(jobDir)
    const snapshots = []
    const progress = startProgress({ label: 'database', phase: 'commit', total: 2 })
    progress.onUpdate((snap) => snapshots.push(snap))

    const results = await commitConfirmed({ state, progress })
    endProgress(progress, '2/2 committed')

    expect(results).toHaveLength(2)
    expect(results.every((r) => r.status === 'committed')).toBe(true)
    expect(commitBook).toHaveBeenCalledTimes(2)

    const final = getProgress()
    expect(final.phase).toBe('commit')
    expect(final.phaseLabel).toBe('Committing to database')
    expect(final.done).toBe(true)
    expect(final.fraction).toBe(1)
    expect(final.total).toBe(2)
    expect(final.current).toBe(2)
    expect(final.failed).toBe(0)
    expect(final.summary).toBe('2/2 committed')

    const midFlight = snapshots.filter((s) => !s.done)
    expect(midFlight.some((s) => s.current === 1 && s.total === 2)).toBe(true)
    expect(midFlight.some((s) => s.message.includes('Dune'))).toBe(true)
    expect(midFlight.some((s) => s.message.includes('Neuromancer'))).toBe(true)
    expect(midFlight.some((s) => s.message.includes('writing to database'))).toBe(true)
    expect(midFlight.every((s) => s.fraction === s.current / 2)).toBe(true)

    const messages = final.events.map((e) => e.message)
    expect(messages).toEqual([
      'committed "Dune" → p-1 (front + back)',
      'committed "Neuromancer" → p-2 (front +)',
    ])
  })

  it('skips a book whose product already has its front and back images, uploading nothing', async () => {
    const state = await makeState(jobDir)
    getProductImages.mockResolvedValueOnce({
      images: ['https://r2.test/old-front.webp', 'https://r2.test/old-back.webp'],
      thumbnails: ['https://r2.test/old-front-card.webp', 'https://r2.test/old-back-card.webp'],
    })

    const results = await commitConfirmed({ state })

    expect(results[0]).toMatchObject({ key: 'dune', status: 'skipped', error: null })
    expect(results[0].reason).toMatch(/already has 2 images/)
    expect(results[1].status).toBe('committed')
    expect(putIfMissing).toHaveBeenCalledTimes(2)
    expect(commitBook).toHaveBeenCalledTimes(1)
    expect(commitBook).toHaveBeenCalledWith(expect.objectContaining({ productId: 'p-2' }))
    const dune = state.getBook('dune')
    expect(dune.status).toBe('committed')
    expect(dune.skipped).toMatch(/already has 2 images/)
    expect(dune.urls).toMatchObject({ frontDetail: 'https://r2.test/old-front.webp', backDetail: 'https://r2.test/old-back.webp' })
  })

  it('skips when the exact image URLs this book would upload are already on the product', async () => {
    const state = await makeState(jobDir)
    getProductImages.mockResolvedValueOnce({ images: [], thumbnails: [] })
    getProductImages.mockResolvedValueOnce({
      images: ['https://r2.test/optimized/detail/neuromancer/neuromancer-front.webp'],
      thumbnails: [],
    })

    const results = await commitConfirmed({ state })

    expect(results.map((r) => r.status)).toEqual(['committed', 'skipped'])
    expect(results[1].reason).toMatch(/already uploaded/)
    expect(commitBook).toHaveBeenCalledTimes(1)
  })

  it('reports a skip when commitBook finds the covers under the row lock', async () => {
    const state = await makeState(jobDir)
    commitBook.mockImplementationOnce(async () => ({
      skipped: true,
      reason: 'product already has 2 images (front and back)',
      images: ['x', 'y'],
      thumbnails: ['xc', 'yc'],
    }))

    const results = await commitConfirmed({ state })

    expect(results[0].status).toBe('skipped')
    expect(state.getBook('dune').urls.frontDetail).toBe('x')
  })

  it('keeps the bar moving and records errors when a book fails to commit', async () => {
    const state = await makeState(jobDir)
    commitBook.mockImplementationOnce(async () => {
      throw new Error('product p-1 not found')
    })

    const results = await commitConfirmed({ state })
    expect(results[0]).toMatchObject({ key: 'dune', status: 'failed', error: 'product p-1 not found' })
    expect(results[1]).toMatchObject({ key: 'neuromancer', status: 'committed' })

    const final = getProgress()
    expect(final.done).toBe(true)
    expect(final.fraction).toBe(1)
    expect(final.succeeded).toBe(1)
    expect(final.failed).toBe(1)
    expect(final.summary).toBe('1/2 committed')
    expect(final.events.find((e) => e.level === 'error').message).toContain('product p-1 not found')
    expect(putIfMissing).toHaveBeenCalledTimes(6)
  })

  it('refuses to commit a dry-run job without starting progress', async () => {
    const state = await makeState(jobDir)
    state.dryRun = true
    await expect(commitConfirmed({ state })).rejects.toThrow(/dry-run/)
    expect(getProgress()).toBeNull()
  })

  it('does not finish a progress tracker passed in by the caller', async () => {
    const state = await makeState(jobDir)
    const progress = startProgress({ label: 'batch', phase: 'commit', total: 2 })
    await commitConfirmed({ state, progress })
    expect(getProgress().done).toBe(false)
    expect(getProgress().current).toBe(2)
  })

  it('passes genres from book.enrich to commitBook', async () => {
    const state = await makeState(jobDir)
    state.setBook('dune', { enrich: { genres: ['Fiction', 'Religion'] } })
    await commitConfirmed({ state })
    expect(commitBook).toHaveBeenCalledWith(
      expect.objectContaining({ productId: 'p-1', genre: ['Fiction', 'Religion'] }),
    )
  })
})

describe('mergeGenres', () => {
  it('merges existing and incoming genres, deduping case-insensitively', () => {
    expect(mergeGenres(['Fiction', 'Religion'], ['fiction', 'Science'])).toEqual([
      'Fiction',
      'Religion',
      'Science',
    ])
  })

  it('tolerates missing arrays', () => {
    expect(mergeGenres(undefined, ['Fiction'])).toEqual(['Fiction'])
    expect(mergeGenres(['Fiction'], undefined)).toEqual(['Fiction'])
  })
})

describe('duplicateImageReason', () => {
  it('allows a commit when the product has fewer than two images and none of ours', () => {
    expect(duplicateImageReason([], ['a', 'b'])).toBeNull()
    expect(duplicateImageReason(['front'], ['back'])).toBeNull()
    expect(duplicateImageReason(['front'], ['front', 'back'])).toBeNull()
  })

  it('flags covers already present or a product that already has front and back', () => {
    expect(duplicateImageReason(['a', 'b'], ['a', 'b'])).toMatch(/already uploaded/)
    expect(duplicateImageReason(['a'], ['a'])).toMatch(/already uploaded/)
    expect(duplicateImageReason(['x', 'y'], ['a'])).toMatch(/already has 2 images/)
    expect(duplicateImageReason(null, [])).toBeNull()
  })
})

describe('mergePairs', () => {
  it('keeps the new front pair at index 0 of both columns when re-committing a swapped product', () => {
    const merged = mergePairs(
      ['frontD', 'backD'],
      ['frontC', 'backC'],
      ['backD', 'frontD'],
      ['backC', 'frontC'],
    )
    expect(merged.images).toEqual(['frontD', 'backD'])
    expect(merged.thumbnails).toEqual(['frontC', 'backC'])
  })

  it('stays index-aligned when a thumbnail is missing for a detail', () => {
    const merged = mergePairs(['frontD', 'backD'], ['frontC'], ['oldD'], ['oldC'])
    expect(merged.images).toEqual(['frontD', 'backD', 'oldD'])
    expect(merged.thumbnails).toEqual(['frontC', null, 'oldC'])
  })

  it('dedups by detail URL, keeping the first pair', () => {
    const merged = mergePairs(['aD'], ['aC'], ['aD', 'bD'], ['aC-stale', 'bC'])
    expect(merged.images).toEqual(['aD', 'bD'])
    expect(merged.thumbnails).toEqual(['aC', 'bC'])
  })

  it('pads legacy rows whose thumbnails array is shorter than images', () => {
    const merged = mergePairs(null, null, ['x1', 'x2', 'x3'], ['y1'])
    expect(merged.images).toEqual(['x1', 'x2', 'x3'])
    expect(merged.thumbnails).toEqual(['y1', null, null])
  })

  it('handles empty and missing inputs', () => {
    expect(mergePairs(undefined, undefined, undefined, undefined)).toEqual({ images: [], thumbnails: [] })
    expect(mergePairs([], [], [], [])).toEqual({ images: [], thumbnails: [] })
  })

  it('appends when placement is back so a late back-only commit cannot hijack index 0', () => {
    const merged = mergePairs(['backD'], ['backC'], ['frontD'], ['frontC'], 'back')
    expect(merged.images).toEqual(['frontD', 'backD'])
    expect(merged.thumbnails).toEqual(['frontC', 'backC'])
  })

  it('prepends by default so a late front commit leads', () => {
    const merged = mergePairs(['frontD'], ['frontC'], ['backD'], ['backC'], 'front')
    expect(merged.images).toEqual(['frontD', 'backD'])
    expect(merged.thumbnails).toEqual(['frontC', 'backC'])
  })
})