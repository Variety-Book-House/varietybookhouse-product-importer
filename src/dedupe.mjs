// A book's covers are its front and back, so a product holds at most this many.
export const MAX_COVER_IMAGES = 2

/**
 * Why committing `wantedImages` (detail URLs this book would add) would only duplicate what the
 * product already has, or null when the commit should go ahead. Pure so commit.mjs (before any
 * upload) and db.commitBook (inside the row lock) apply the exact same rule.
 */
export function duplicateImageReason(existingImages, wantedImages) {
  const existing = (existingImages ?? []).filter(Boolean)
  const wanted = (wantedImages ?? []).filter(Boolean)
  if (wanted.length > 0 && wanted.every((url) => existing.includes(url))) {
    return `image${wanted.length > 1 ? 's' : ''} already uploaded for this product`
  }
  if (existing.length >= MAX_COVER_IMAGES) {
    return `product already has ${existing.length} images (front and back)`
  }
  return null
}
