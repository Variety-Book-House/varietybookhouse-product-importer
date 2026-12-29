import fs from 'node:fs'
import path from 'node:path'
import { buildVariants, safeName, slugFromTitle } from './image.mjs'
import { putIfMissing, publicUrl } from './r2.mjs'
import { commitBook, getProductImages } from './db.mjs'
import { duplicateImageReason } from './dedupe.mjs'
import { startProgress, endProgress } from './progress.mjs'

function variantKey(kind, slug, name) {
  return `optimized/${kind === 'card' ? 'card' : 'detail'}/${slug}/${name}.webp`
}

async function uploadVariant(kind, slug, name, buf) {
  const key = variantKey(kind, slug, name)
  await putIfMissing(key, buf)
  return publicUrl(key)
}

export async function commitConfirmed({ state, progress: given = null }) {
  if (state.dryRun) {
    throw new Error('dry-run state cannot commit; re-run without --dry-run')
  }

  const cropsDir = path.join(state.jobDir, 'crops')
  const originalsDir = path.join(state.jobDir, 'originals')

  function sourceFile(entry) {
    const dir = entry.useOriginal ? originalsDir : cropsDir
    const file = path.join(dir, `${entry.sha}.jpg`)
    if (!fs.existsSync(file)) {
      const fallback = path.join(entry.useOriginal ? cropsDir : originalsDir, `${entry.sha}.jpg`)
      if (fs.existsSync(fallback)) return fallback
      throw new Error(`${entry.useOriginal ? 'original' : 'crop'} file missing: ${file}`)
    }
    return file
  }

  const results = []
  const targets = Object.values(state.books)
    .filter((b) => b.status !== 'committed' && !b.dismissed && (b.chosenProductId || b.createdProductId))
    .sort((a, b) => (a.sortIndex ?? 0) - (b.sortIndex ?? 0))

  const progress = given ?? startProgress({ label: 'database', phase: 'commit', total: targets.length })
  try {
    // A skipped book is not an error: the product already has its covers, so it is marked done
    // (pointing at what is already there) with the reason shown to the user.
    const skipBook = (book, reason, found) => {
      state.setBook(book.key, {
        status: 'committed',
        commitError: null,
        skipped: reason,
        urls: {
          frontDetail: found.images?.[0] ?? null,
          frontCard: found.thumbnails?.[0] ?? null,
          backDetail: found.images?.[1] ?? null,
          backCard: found.thumbnails?.[1] ?? null,
        },
      })
      state.save()
      results.push({ key: book.key, status: 'skipped', error: null, reason })
      progress.log(`skipped "${book.title}": ${reason} — nothing uploaded`)
      progress.step()
    }

    for (const book of targets) {
      progress.start('commit', { total: targets.length, message: book.title || book.key })
      try {
        const productId = book.chosenProductId || book.createdProductId
        const frontEntry = state.getImage(book.front)
        if (!frontEntry || !book.front) throw new Error('front image missing from state')

        const backEntry = book.back ? state.getImage(book.back) : null
        if (book.back && !backEntry) throw new Error('back image missing from state')

        const slug = slugFromTitle(book.title, frontEntry.sha)
        const frontName = safeName(frontEntry.file)
        const backName = backEntry ? safeName(backEntry.file) : null

        // Look before uploading anything: when the product already carries these covers (or
        // already has its front and back) the book is skipped, not uploaded and merged again.
        const wanted = [publicUrl(variantKey('detail', slug, frontName))]
        if (backName) wanted.push(publicUrl(variantKey('detail', slug, backName)))
        const existing = await getProductImages(productId)
        if (!existing) throw new Error(`product ${productId} not found`)
        const duplicate = duplicateImageReason(existing.images, wanted)
        if (duplicate) {
          skipBook(book, duplicate, existing)
          continue
        }

        progress.setMessage(`${book.title || book.key} — building variants`)
        const frontV = await buildVariants(fs.readFileSync(sourceFile(frontEntry)))

        progress.setMessage(`${book.title || book.key} — uploading front`)
        const frontDetail = await uploadVariant('detail', slug, frontName, frontV.detail)
        const frontCard = await uploadVariant('card', slug, frontName, frontV.card)

        let backDetail = null
        let backCard = null
        if (backEntry) {
          progress.setMessage(`${book.title || book.key} — uploading back`)
          const backV = await buildVariants(fs.readFileSync(sourceFile(backEntry)))
          backDetail = await uploadVariant('detail', slug, backName, backV.detail)
          backCard = await uploadVariant('card', slug, backName, backV.card)
        }

        const newImages = [frontDetail, ...(backDetail ? [backDetail] : [])]
        const newThumbnails = [frontCard, ...(backCard ? [backCard] : [])]
        // Where this book's covers belong relative to covers already on the
        // product (front/back of the same book can arrive in different commits —
        // e.g. front grouped by title, back matched by shop code). A book whose
        // leading cover is actually a back must APPEND, never hijack index 0.
        const placement = (frontEntry.positionOverride ?? frontEntry.ocr?.position) || 'front'

        progress.setMessage(`${book.title || book.key} — writing to database`)
        const written = await commitBook({
          productId,
          newImages,
          newThumbnails,
          isbn: book.isbn || null,
          genre: book.genres ?? book.enrich?.genres ?? [],
          orientation: 'portrait',
          placement,
        })

        if (written?.skipped) {
          skipBook(book, written.reason, written)
          continue
        }

        state.setBook(book.key, {
          status: 'committed',
          commitError: null,
          skipped: null,
          urls: { frontDetail, frontCard, backDetail, backCard },
        })
        state.save()
        results.push({ key: book.key, status: 'committed', error: null })
        progress.log(`committed "${book.title}" → ${productId} (front +${backDetail ? ' back' : ''})`)
        progress.step()
      } catch (e) {
        state.setBook(book.key, { commitError: e.message })
        state.save()
        results.push({ key: book.key, status: 'failed', error: e.message })
        progress.log(`commit failed for "${book.title}": ${e.message}`, { level: 'error' })
        progress.step({ ok: false })
      }
    }
  } finally {
    if (!given) {
      const ok = results.filter((r) => r.status === 'committed').length
      const skipped = results.filter((r) => r.status === 'skipped').length
      endProgress(
        progress,
        `${ok}/${results.length} committed${skipped ? `, ${skipped} skipped (images already found)` : ''}`,
      )
    }
  }

  return results
}
