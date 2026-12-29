import 'dotenv/config'

/**
 * Same convention as the website (src/drizzle/database-url.ts):
 *   DB_TARGET=main -> DATABASE_URL_MAIN
 *   DB_TARGET=dev  -> DATABASE_URL_DEV
 *   unset          -> DATABASE_URL
 * Unlike the website, an unset DB_TARGET also accepts a lone DATABASE_URL_MAIN / DATABASE_URL_DEV
 * when nothing else is configured, so a .env that only has the website-style name still works.
 * With both set and no DB_TARGET it refuses to guess which database to write to.
 */
export function resolveDatabaseUrl(env = process.env) {
  const target = (env.DB_TARGET || '').trim()
  if (target && target !== 'main' && target !== 'dev') {
    return { url: '', source: null, error: `DB_TARGET must be "main" or "dev", got "${target}"` }
  }
  const named = { main: 'DATABASE_URL_MAIN', dev: 'DATABASE_URL_DEV' }
  if (target) {
    const name = named[target]
    return env[name]
      ? { url: env[name], source: name }
      : { url: '', source: null, error: `DB_TARGET=${target} but ${name} is not set` }
  }
  if (env.DATABASE_URL) return { url: env.DATABASE_URL, source: 'DATABASE_URL' }
  const only = Object.values(named).filter((name) => env[name])
  if (only.length === 1) return { url: env[only[0]], source: only[0] }
  if (only.length > 1) {
    return { url: '', source: null, error: 'both DATABASE_URL_MAIN and DATABASE_URL_DEV are set; set DB_TARGET=main or dev' }
  }
  return { url: '', source: null, error: 'DATABASE_URL is required (set it in .env, see .env.example)' }
}

export function loadConfig({ needDb = false, needR2 = false } = {}) {
  const errors = []

  const db = resolveDatabaseUrl()
  const config = {
    databaseUrl: db.url,
    databaseUrlSource: db.source,
    r2AccountId: process.env.R2_ACCOUNT_ID || '',
    r2AccessKeyId: process.env.R2_ACCESS_KEY_ID || '',
    r2SecretAccessKey: process.env.R2_SECRET_ACCESS_KEY || '',
    r2Bucket: process.env.R2_BUCKET || 'products',
    r2PublicUrl: process.env.R2_PUBLIC_URL || '',
    webPort: parseInt(process.env.WEB_PORT, 10) || 4173,
  }

  if (needDb && !config.databaseUrl) {
    errors.push(db.error)
  }
  if (needR2) {
    if (!config.r2AccountId) errors.push('R2_ACCOUNT_ID is required')
    if (!config.r2AccessKeyId) errors.push('R2_ACCESS_KEY_ID is required')
    if (!config.r2SecretAccessKey) errors.push('R2_SECRET_ACCESS_KEY is required')
    if (!config.r2PublicUrl) errors.push('R2_PUBLIC_URL is required')
  }
  return { ok: errors.length === 0, errors, config }
}
