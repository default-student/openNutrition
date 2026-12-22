// Server-side sessions. The browser holds a random 256-bit token in an HttpOnly cookie; the
// database holds only its SHA-256, so a leaked database cannot be replayed as cookies.
import { createHash, randomBytes } from 'node:crypto'
import { and, eq, gt, isNull, lt } from 'drizzle-orm'
import type { Db } from '@/db'
import { apiTokens, sessions, users } from '@/db/schema'
import { config, cookieSecure } from './config'
import { HttpError } from './http'

export const SESSION_COOKIE = 'on_session'
const DAY = 86_400_000

export const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
export const newToken = () => randomBytes(32).toString('base64url')

export type User = typeof users.$inferSelect
export type PublicUser = Omit<User, 'passwordHash'>

export function publicUser(u: User): PublicUser {
  const { passwordHash: _ignored, ...rest } = u
  return rest
}

export async function createSession(db: Db, userId: string, userAgent: string | null): Promise<{ token: string; expiresAt: Date }> {
  const token = newToken()
  const expiresAt = new Date(Date.now() + config().SESSION_DAYS * DAY)
  await db.insert(sessions).values({ id: sha256(token), userId, expiresAt, userAgent: userAgent?.slice(0, 300) ?? null })
  // opportunistic cleanup of expired sessions
  await db.delete(sessions).where(lt(sessions.expiresAt, new Date()))
  return { token, expiresAt }
}

export function sessionCookie(token: string, expiresAt: Date): string {
  const parts = [`${SESSION_COOKIE}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Expires=${expiresAt.toUTCString()}`]
  if (cookieSecure()) parts.push('Secure')
  return parts.join('; ')
}

/**
 * Set on a new account until the setup survey is finished or skipped, so the proxy can send it
 * straight to /welcome instead of flashing Today first. Not a secret: it only picks a screen.
 */
export const SETUP_COOKIE = 'on_setup'
export function setupCookie(pending: boolean): string {
  const parts = [`${SETUP_COOKIE}=${pending ? '1' : ''}`, 'Path=/', 'SameSite=Lax', pending ? 'Max-Age=2592000' : 'Max-Age=0']
  if (cookieSecure()) parts.push('Secure')
  return parts.join('; ')
}

export function clearSessionCookie(): string {
  const parts = [`${SESSION_COOKIE}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
  if (cookieSecure()) parts.push('Secure')
  return parts.join('; ')
}

export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get('cookie')
  if (!header) return null
  for (const part of header.split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim())
  }
  return null
}

export interface AuthContext {
  user: User
  via: 'session' | 'token'
  scopes: string[] | null
  sessionId?: string
}

/** Resolve the caller from the session cookie (or an API token). Returns null when anonymous. */
export async function authenticate(db: Db, req: Request): Promise<AuthContext | null> {
  const authz = req.headers.get('authorization')
  if (authz?.startsWith('Bearer ')) {
    const hash = sha256(authz.slice(7).trim())
    const rows = await db
      .select({ user: users, token: apiTokens })
      .from(apiTokens)
      .innerJoin(users, eq(users.id, apiTokens.userId))
      .where(and(eq(apiTokens.tokenHash, hash), isNull(apiTokens.revokedAt)))
      .limit(1)
    if (!rows[0]) return null
    await db.update(apiTokens).set({ lastUsedAt: new Date() }).where(eq(apiTokens.id, rows[0].token.id))
    return { user: rows[0].user, via: 'token', scopes: rows[0].token.scopes }
  }

  const token = readCookie(req, SESSION_COOKIE)
  const viaCookie = token ? await sessionUser(db, token) : null
  if (viaCookie) return viaCookie
  // LOGIN_REQUIRED=false: nobody signs in, so whoever reaches the server is its one local user
  if (!config().LOGIN_REQUIRED) {
    const { localUser } = await import('@/modules/account/local')
    return { user: await localUser(db), via: 'session', scopes: null }
  }
  return null
}

async function sessionUser(db: Db, token: string): Promise<AuthContext | null> {
  const id = sha256(token)
  const rows = await db
    .select({ user: users, session: sessions })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.id, id), gt(sessions.expiresAt, new Date())))
    .limit(1)
  const row = rows[0]
  if (!row) return null
  // sliding expiry, written at most once an hour
  if (Date.now() - row.session.lastSeenAt.getTime() > 3_600_000) {
    await db
      .update(sessions)
      .set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + config().SESSION_DAYS * DAY) })
      .where(eq(sessions.id, id))
  }
  return { user: row.user, via: 'session', scopes: null, sessionId: id }
}

/**
 * The scope of a token for the person's own AI assistant (MCP, src/modules/mcp): it may use the
 * app's ordinary routes for what a diary is made of, as the person would in the app.
 */
export const ASSISTANT_SCOPE = 'app:assistant'

/**
 * What such a token reaches. A list of what is allowed, so a route added later stays closed until
 * it is named here. Never the account itself: sign-in, password, passkeys, sessions, tokens,
 * settings, export, imports, admin, push, the links to other apps and the photo analysis.
 */
const ASSISTANT_ANY = /^\/api\/v1\/(diary|foods|favourites|saved-meals|recipes|supplements|stack|intakes|body-weights|measurements|barcode|me\/servings|me\/targets)(\/|$)/
const ASSISTANT_READ = /^\/api\/v1\/(me|me\/progress|analytics\/[a-z]+|checkin|sources|integration\/opengym\/training)$/

export function assistantMayCall(req: Request): boolean {
  let path: string
  try {
    path = new URL(req.url).pathname
  } catch {
    return false
  }
  // a path that had to be normalised is not one of ours
  if (path.includes('//') || path.includes('..') || path.includes('%')) return false
  if (ASSISTANT_ANY.test(path)) return true
  return (req.method === 'GET' || req.method === 'HEAD') && ASSISTANT_READ.test(path)
}

/**
 * Session-only access to the full app. API tokens are limited to the scopes they were granted:
 * a route names the scope it accepts, and the routes that name none take the assistant's scope
 * where assistantMayCall allows it.
 */
export async function requireUser(db: Db, req: Request, scope?: string): Promise<AuthContext> {
  const ctx = await authenticate(db, req)
  if (!ctx) throw new HttpError(401, 'unauthenticated', 'Sign in required')
  if (ctx.via === 'token') {
    const allowed = scope ? ctx.scopes?.includes(scope) : ctx.scopes?.includes(ASSISTANT_SCOPE) && assistantMayCall(req)
    if (!allowed) throw new HttpError(403, 'insufficient_scope', 'This token cannot access this resource')
  }
  return ctx
}

export async function requireAdmin(db: Db, req: Request): Promise<AuthContext> {
  const ctx = await requireUser(db, req)
  if (ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden', 'Admins only')
  return ctx
}
