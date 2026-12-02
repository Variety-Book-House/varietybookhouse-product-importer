# Skills for varietybookhouse-product-importer

Standalone Node ESM tool (no framework) that turns scanned book covers into catalogue rows. Pipeline stages are crop, barcode, OCR, match and enrich. Uses `sharp`, `pg`, the AWS S3 client for Cloudflare R2, Python helpers (OpenCV, rembg, EasyOCR) over a JSON file protocol, a local LLM in LM Studio, and `vitest`. Read `AGENTS.md` and `CONTRACT.md` before changing behaviour.

Where each skill lives:
- **global** is in `~/.claude/skills/`
- **built-in** ships with Claude Code

## Use these every time

| Skill | Source | Use it for |
|---|---|---|
| `tdd` | global | The only gate is `npm test` (`vitest run`). It must stay under about a second with no network, DB, R2 or Python. Set `BSI_SKIP_SAM=1` in tests that touch cropping. Match scoring and state transitions are the best places to write tests first. |
| `nodejs-backend-patterns` | global | Async flow control, error handling and the small HTTP review server in `src/web.mjs`. Failures in enrichment are recorded and retried, not thrown, so follow that pattern. |
| `security-review` | built-in | `.env` holds `DATABASE_URL` and R2 credentials, and the review server accepts uploads and crop requests. Check path handling and that secrets never land in `job/state.json`. |
| `code-review` | built-in | Before commit or PR. |

## Use when the task calls for it

| Skill | Source | Trigger |
|---|---|---|
| `simplify` | built-in | Tidying `pipeline.mjs` after changes. |
| `graphify` | global | Seeing how stages and shared state connect. |
| `grill-me` | local to the website repo; not installed here | Planning changes to match scoring or the state schema before editing `CONTRACT.md`. |

## Not a fit

- All `vercel:*` skills, `vercel-react-best-practices`, `vercel-composition-patterns`, `nextjs-*`: no React, Next.js or Vercel hosting.
- `drizzle`: this tool uses raw `pg`, and it writes to the website's `products` table. Check schema changes against `varietybookhouse-website/src/drizzle/schema.ts` instead.
- `claude-api`: enrichment uses Google Books, Open Library and a local LM Studio model, not Claude.
- `ffmpeg`: images only, no video or audio.
- `stripe-integration`, `firebase-auth-basics`, `redis-core`: no matching stack.
