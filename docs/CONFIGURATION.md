# Configuration

Everything a server reads from `.env`. The file `.env.example` has a comment on every line; this is the reference.


Everything is in [`.env.example`](.env.example) with a comment per line. The ones you will touch:

| Variable | Default | What it does |
| --- | --- | --- |
| `DATABASE_URL` | `pglite:./data/pglite` | `postgres://…` in production; `pglite:` runs Postgres in-process for dev and tests |
| `POSTGRES_PASSWORD` | (required with Compose) | Database password Compose uses |
| `APP_URL` | `http://localhost:3000` | Public URL; `https://` makes cookies `Secure`; passkeys are bound to it |
| `RP_ID` | host of `APP_URL` | Passkey domain. Set the shared parent domain (e.g. `example.org`) on openNutrition and openGym to use the same passkeys on both |
| `PRIVACY_OPERATOR`, `PRIVACY_CONTACT`, `PRIVACY_BACKUP_RETENTION` | empty | Your name, contact and backup retention on the privacy page |
| `REGISTRATION_OPEN` | `true` | New accounts allowed (the first one always is). `false` = only with an invite code from the admin |
| `LOGIN_REQUIRED` | `true` | `false` = no sign-in, one local user. Only behind your own network or VPN, see [Who gets in](SELF_HOSTING.md#who-gets-in) |
| `REGISTER_LIMIT_PER_HOUR` | `5` | Sign-ups per IP and hour |
| `TRUST_PROXY` | `false` | Behind a proxy or Cloudflare: read the client IP for rate limits |
| `AUTO_MIGRATE` | `false` (`true` in the image and in `.env.example`) | Apply migrations on start. With `false`, run `npm run db:migrate` on every upgrade; the server logs a warning when the database is behind |
| `OFF_ENABLED`, `OFF_USER_AGENT` | `true`, placeholder | Open Food Facts lookups; put a real contact in the user agent |
| `OFF_USER`, `OFF_PASSWORD` | empty | Optional Open Food Facts account; lookups then carry its session |
| `OFF_READS_PER_MINUTE`, `OFF_SEARCHES_PER_MINUTE` | `15`, `10` | This server's own request budget, inside Open Food Facts' limits per address |
| `USDA_ENABLED`, `USDA_API_KEY` | `false` | Live USDA search (bulk import needs no key) |
| `DSLD_ENABLED` | `true` | NIH supplement label search |
| `AI_PROVIDER` | `none` | `ollama`, `anthropic` (Claude), `openai-compatible` or `mock`; the admin can also set it in the app |
| `CLAUDE_CODE_BRIDGE_URL`, `CLAUDE_CODE_BRIDGE_SECRET` | none | Photos through Claude Code on this server with your own Claude plan, for your own account only: [docs/CLAUDE_CODE.md](CLAUDE_CODE.md) |
| `ANTHROPIC_API_KEY`, `ANTHROPIC_MODEL` | none, `claude-opus-5-5` | Claude for meal photos and labels, with an API key from console.anthropic.com (billed per photo). A Claude.ai subscription cannot be used: Anthropic does not allow those in other apps |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | `localhost:11434`, `gemma3:4b` | Local vision model |
| `OPENGYM_URL` | guessed | openGym server offered when linking (else `gym.<your domain>`) |
| `INTEGRATION_ORIGINS` | origin of `OPENGYM_URL` | browser origins (comma separated) allowed to read the summary and redeem a pairing code, e.g. the openGym web app; never `*`. With this and `OPENGYM_URL` both empty, any origin may |
| `UPLOAD_DIR`, `MAX_UPLOAD_MB` | `./uploads`, `10` | Kept meal photos (default retention: deleted right after analysis) |

Push reminders (water, supplements) need HTTPS; the VAPID keys are created on first start and stored in the
database.

