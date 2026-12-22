import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { call, freshDb, signUp } from '../helpers'
import { POST as mcp, GET as mcpGet } from '@/app/api/mcp/route'
import { POST as createToken } from '@/app/api/v1/me/tokens/route'
import { GET as day } from '@/app/api/v1/diary/[date]/route'
import { POST as contribute } from '@/app/api/v1/foods/route'
import { today } from '@/modules/mcp/tools'

let h: Awaited<ReturnType<typeof freshDb>>
let alice: Awaited<ReturnType<typeof signUp>>
let write: Record<string, string>
let read: Record<string, string>
let foodId: string

const token = async (scopes: string[]) => ({ authorization: `Bearer ${(await call(createToken, 'POST', '/x', { cookie: alice.cookie, body: { name: 'assistant', scopes } })).json.token}` })
const rpc = (headers: Record<string, string>, method: string, params?: unknown, id: number | null = 1) => call(mcp, 'POST', '/api/mcp', { headers, body: { jsonrpc: '2.0', ...(id === null ? {} : { id }), method, params } })
/** Call a tool and read its answer: the JSON it returned, or the text of its error. */
async function tool(headers: Record<string, string>, name: string, args: unknown = {}) {
  const r = await rpc(headers, 'tools/call', { name, arguments: args })
  const res = r.json.result
  if (!res) return { rpcError: r.json.error }
  const text = res.content[0].text as string
  return res.isError ? { error: text } : JSON.parse(text)
}

beforeAll(async () => {
  h = await freshDb()
  alice = await signUp('alice')
  write = await token(['diary:read', 'diary:write'])
  read = await token(['diary:read'])
  const f = await call(contribute, 'POST', '/x', {
    cookie: alice.cookie,
    body: { name: 'Haferflocken zart', brand: 'Testmarke', basisUnit: 'g', nutrients: { energy: 370, protein: 13.5, carbohydrate: 58.7, fat: 7 }, servings: [{ label: '1 Portion', quantity: 40, unit: 'g' }] },
  })
  if (f.status !== 201) throw new Error(JSON.stringify(f.json))
  foodId = f.json.food.id
})
afterAll(() => h.close())

describe('MCP endpoint', () => {
  it('needs a token with an assistant scope', async () => {
    expect((await call(mcp, 'POST', '/api/mcp', { body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status).toBe(401)
    // a session cookie is not a token
    expect((await call(mcp, 'POST', '/api/mcp', { cookie: alice.cookie, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status).toBe(401)
    expect((await rpc({ authorization: 'Bearer on_nope' }, 'ping')).status).toBe(401)
    expect((await rpc(await token(['summary:read']), 'ping')).status).toBe(403)
    expect((await call(mcpGet as never, 'GET', '/api/mcp')).status).toBe(405)
  })

  it('speaks the protocol: initialize, notifications, unknown methods', async () => {
    const init = await rpc(read, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } })
    expect(init.status).toBe(200)
    expect(init.json.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'opennutrition' } })
    expect(init.json.result.instructions).toContain('Ask before you log')
    expect((await rpc(read, 'initialize', { protocolVersion: '1999-01-01' })).json.result.protocolVersion).toBe('2025-11-25')
    const note = await rpc(read, 'notifications/initialized', undefined, null)
    expect(note.status).toBe(202)
    expect(note.json).toBeNull()
    expect((await rpc(read, 'resources/list')).json.error.code).toBe(-32601)
    expect((await rpc(read, 'ping')).json).toEqual({ jsonrpc: '2.0', id: 1, result: {} })
  })

  it('lists only the tools the token may use, with the person\'s meals', async () => {
    const all = (await rpc(write, 'tools/list')).json.result.tools
    expect(all.map((t: { name: string }) => t.name)).toEqual(['get_day', 'search_foods', 'recent_foods', 'log_food', 'log_custom', 'update_entry', 'delete_entry'])
    expect(all.find((t: { name: string }) => t.name === 'log_food').inputSchema.properties.meal.enum).toEqual(['breakfast', 'lunch', 'dinner', 'snacks', 'drinks'])
    const some = (await rpc(read, 'tools/list')).json.result.tools
    expect(some.map((t: { name: string }) => t.name)).toEqual(['get_day', 'search_foods', 'recent_foods'])
    // and a tool that is not listed cannot be called
    expect((await tool(read, 'log_custom', { name: 'x', kcal: 1, meal: 'lunch' })).rpcError.code).toBe(-32602)
  })

  it('searches, logs, corrects and removes, and the app sees it', async () => {
    const found = await tool(write, 'search_foods', { query: 'haferflocken' })
    expect(found.foods[0]).toMatchObject({ food_id: foodId, name: 'Haferflocken zart', per: '100 g', kcal: 370, protein_g: 13.5 })
    const portion = found.foods[0].portions[0]
    expect(portion).toMatchObject({ label: '1 Portion', is: '40 g' })

    const a = await tool(write, 'log_food', { food_id: foodId, amount: 60, meal: 'breakfast' })
    expect(a.logged).toMatchObject({ name: 'Haferflocken zart', meal: 'breakfast', amount: 60, unit: 'g', kcal: 222, protein_g: 8.1 })
    expect(a.date).toBe(today({ settings: {} } as never))
    const b = await tool(write, 'log_food', { food_id: foodId, amount: 2, unit: portion.unit, meal: 'snacks', date: '2026-10-15' })
    expect(b.logged).toMatchObject({ amount: 2, equals: '80 g', kcal: 296 })
    const c = await tool(write, 'log_custom', { name: 'Döner', kcal: 750, protein_g: 40, meal: 'dinner', date: '2026-10-15', note: 'großer Döner, Kalb' })
    expect(c.logged).toMatchObject({ name: 'Döner', kcal: 750, estimated: true, note: 'großer Döner, Kalb' })
    expect(c.day_total).toMatchObject({ kcal: 1046, protein_g: 50.8 })

    const d = await tool(write, 'get_day', { date: '2026-10-15' })
    expect(d.meals.map((m: { meal: string }) => m.meal)).toEqual(['dinner', 'snacks'])
    expect(d.total.kcal).toBe(1046)
    const seen = await call(day, 'GET', '/x', { cookie: alice.cookie, params: { date: '2026-10-15' } })
    expect(seen.json.totals.food.totals.energy).toBe(1046)

    const u = await tool(write, 'update_entry', { entry_id: b.logged.entry_id, amount: 1, meal: 'breakfast' })
    expect(u.entry).toMatchObject({ meal: 'breakfast', kcal: 148 })
    expect(u.day_total.kcal).toBe(898)
    expect(await tool(write, 'delete_entry', { entry_id: c.logged.entry_id })).toEqual({ deleted: c.logged.entry_id })
    expect((await tool(write, 'get_day', { date: '2026-10-15' })).total.kcal).toBe(148)
    expect((await tool(write, 'recent_foods')).foods[0]).toMatchObject({ food_id: foodId, last_logged: { unit: expect.any(String) } })
  })

  it('answers mistakes as tool errors the assistant can read', async () => {
    expect((await tool(write, 'log_food', { food_id: foodId, amount: 0, meal: 'lunch' })).error).toContain('amount')
    expect((await tool(write, 'log_food', { food_id: foodId, amount: 1, meal: 'brunch' })).error).toContain('meal')
    expect((await tool(write, 'log_food', { food_id: foodId, amount: 1, unit: 'cup', meal: 'lunch' })).error).toContain('serving:<id>')
    expect((await tool(write, 'delete_entry', { entry_id: '00000000-0000-4000-8000-000000000000' })).error).toContain('not found')
  })

  it('cannot touch another person\'s diary', async () => {
    const bob = await signUp('bob')
    const { POST: add } = await import('@/app/api/v1/diary/entries/route')
    const e = await call(add, 'POST', '/x', { cookie: bob.cookie, body: { date: '2026-10-15', mealSlot: 'lunch', custom: { name: 'Bob', nutrients: { energy: 500 } }, amount: 1, unit: 'serving', sourceKind: 'custom' } })
    expect((await tool(write, 'delete_entry', { entry_id: e.json.entry.id })).error).toContain('not found')
    expect((await tool(write, 'update_entry', { entry_id: e.json.entry.id, amount: 2 })).error).toContain('not found')
  })
})

describe('the assistant scope and the api tool', () => {
  let full: Record<string, string>
  beforeAll(async () => {
    full = await token(['app:assistant'])
  })

  it('carries the diary tools and adds api and api_guide', async () => {
    const names = (await rpc(full, 'tools/list')).json.result.tools.map((t: { name: string }) => t.name)
    expect(names).toEqual(['get_day', 'search_foods', 'recent_foods', 'log_food', 'log_custom', 'update_entry', 'delete_entry', 'api_guide', 'api'])
    // a diary token has neither
    expect((await tool(write, 'api', { method: 'GET', path: '/api/v1/favourites' })).rpcError.code).toBe(-32602)
    const guide = (await rpc(full, 'tools/call', { name: 'api_guide', arguments: {} })).json.result.content[0].text
    expect(guide).toContain('POST /api/v1/intakes')
  })

  it('opens the diary routes to such a token and nothing of the account', async () => {
    const { PUT: fav } = await import('@/app/api/v1/favourites/[foodId]/route')
    const { GET: favs } = await import('@/app/api/v1/favourites/route')
    const { POST: serving } = await import('@/app/api/v1/me/servings/route')
    const { GET: me, PATCH: patchMe } = await import('@/app/api/v1/me/route')
    const { GET: exportAll } = await import('@/app/api/v1/me/export/route')
    const { POST: password } = await import('@/app/api/v1/me/password/route')
    expect((await call(fav, 'PUT', `/api/v1/favourites/${foodId}`, { headers: full, params: { foodId } })).status).toBeLessThan(300)
    expect((await call(favs, 'GET', '/api/v1/favourites', { headers: full })).json.items).toHaveLength(1)
    const s = await call(serving, 'POST', '/api/v1/me/servings', { headers: full, body: { foodId, label: '1 Schale', quantity: 120, unit: 'g' } })
    expect(s.status).toBe(201)
    expect((await tool(full, 'log_food', { food_id: foodId, amount: 1, unit: `serving:${s.json.serving.id}`, meal: 'lunch', date: '2026-10-20' })).logged).toMatchObject({ equals: '120 g', kcal: 444 })
    // reading the profile is fine, changing it is not, and the account is closed
    expect((await call(me, 'GET', '/api/v1/me', { headers: full })).status).toBe(200)
    expect((await call(patchMe, 'PATCH', '/api/v1/me', { headers: full, body: { displayName: 'x' } })).status).toBe(403)
    expect((await call(createToken, 'POST', '/api/v1/me/tokens', { headers: full, body: { name: 'more', scopes: ['app:assistant'] } })).status).toBe(403)
    expect((await call(exportAll as never, 'GET', '/api/v1/me/export', { headers: full })).status).toBe(403)
    expect((await call(password as never, 'POST', '/api/v1/me/password', { headers: full, body: { current: 'a', next: 'b'.repeat(12) } })).status).toBe(403)
    // a path dressed up as an allowed one is not allowed
    expect((await call(patchMe, 'PATCH', '/api/v1/diary/../me', { headers: full, body: { displayName: 'x' } })).status).toBe(403)
    // and the other tokens still reach none of this
    expect((await call(favs, 'GET', '/api/v1/favourites', { headers: write })).status).toBe(403)
  })

  it('the api tool calls the app with the caller\'s token and hands the answer back', async () => {
    const seen: { url: string; init: RequestInit }[] = []
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      seen.push({ url: String(url), init })
      return new Response(JSON.stringify({ items: [1, 2] }), { status: 200 })
    })
    try {
      const r = await tool(full, 'api', { method: 'GET', path: '/api/v1/intakes', query: { from: '2026-10-01', to: '2026-10-02' } })
      expect(r).toEqual({ status: 200, body: { items: [1, 2] } })
      expect(seen[0].url).toBe('http://127.0.0.1:3000/api/v1/intakes?from=2026-10-01&to=2026-10-02')
      expect((seen[0].init.headers as Record<string, string>).authorization).toBe(full.authorization)
      await tool(full, 'api', { method: 'POST', path: '/api/v1/intakes', body: { supplementId: 'x', servings: 1, date: '2026-10-01' } })
      expect(seen[1].init.body).toBe('{"supplementId":"x","servings":1,"date":"2026-10-01"}')
      // nothing but a plain path under /api/v1/ leaves the server
      for (const path of ['/api/v1/../admin', 'http://example.org/api/v1/x', '/api/v1/intakes?x=1', '/api/v2/x', '/api/v1/a%2e%2e/b']) expect((await tool(full, 'api', { method: 'GET', path })).error).toBeTruthy()
      expect(seen).toHaveLength(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
