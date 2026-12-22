import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { offAdapter, offSession, resetOffSession } from '@/modules/sources/off'
import { resetConfig } from '@/server/config'

const env = { ...process.env }
type Call = { url: string; init?: RequestInit }

function stub(answer: (c: Call) => Response) {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const c = { url: String(input), init }
    calls.push(c)
    return answer(c)
  })
  return calls
}
const product = () => new Response(JSON.stringify({ status: 0 }), { status: 200, headers: { 'content-type': 'application/json' } })
const signedIn = () => new Response('', { status: 302, headers: { 'set-cookie': 'session=user_id&me&user_session&abc; Path=/; HttpOnly' } })
const header = (c: Call, name: string) => new Headers(c.init?.headers).get(name)

beforeEach(() => {
  process.env.OFF_BASE_URL = 'https://off.test'
  resetConfig()
  resetOffSession()
})
afterEach(() => {
  process.env = { ...env }
  resetConfig()
  resetOffSession()
  vi.unstubAllGlobals()
})

describe('Open Food Facts account', () => {
  it('sends no cookie and signs in nowhere without an account', async () => {
    const calls = stub(product)
    await offAdapter().lookupBarcode!('3017620422003')
    expect(calls).toHaveLength(1)
    expect(header(calls[0], 'cookie')).toBeNull()
  })

  it('signs in once and sends the session with every request', async () => {
    process.env.OFF_USER = 'me'
    process.env.OFF_PASSWORD = 'secret'
    resetConfig()
    const calls = stub((c) => (c.url.endsWith('/cgi/session.pl') ? signedIn() : product()))
    await offAdapter().lookupBarcode!('3017620422003')
    await offAdapter().lookupBarcode!('4000417025005')
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/cgi/session.pl', '/api/v2/product/3017620422003.json', '/api/v2/product/4000417025005.json'])
    expect(calls[0].init?.method).toBe('POST')
    expect(String(calls[0].init?.body)).toBe('user_id=me&password=secret&.submit=Sign-in')
    expect(header(calls[1], 'cookie')).toBe('session=user_id&me&user_session&abc')
    // the password goes to the sign-in form only
    expect(calls.slice(1).every((c) => !c.url.includes('secret') && !String(c.init?.body ?? '').includes('secret'))).toBe(true)
  })

  it('looks products up without a session when the sign-in fails, and does not retry at once', async () => {
    process.env.OFF_USER = 'me'
    process.env.OFF_PASSWORD = 'wrong'
    resetConfig()
    const calls = stub((c) => (c.url.endsWith('/cgi/session.pl') ? new Response('', { status: 403 }) : product()))
    expect(await offSession()).toBeNull()
    await offAdapter().lookupBarcode!('3017620422003')
    expect(calls.filter((c) => c.url.endsWith('/cgi/session.pl'))).toHaveLength(1)
    expect(header(calls[1], 'cookie')).toBeNull()
  })

  it('stays inside the configured budget', async () => {
    process.env.OFF_READS_PER_MINUTE = '2'
    resetConfig()
    stub(product)
    const off = offAdapter()
    await off.lookupBarcode!('3017620422003')
    await off.lookupBarcode!('3017620422003')
    await expect(off.lookupBarcode!('3017620422003')).rejects.toMatchObject({ kind: 'rate_limited' })
  })
})
