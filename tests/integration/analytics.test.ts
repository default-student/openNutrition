import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { call, freshDb, signUp } from '../helpers'
import { GET as historyRoute } from '@/app/api/v1/analytics/history/route'
import { GET as ringsRoute } from '@/app/api/v1/analytics/rings/route'
import { GET as weights, POST as addWeight } from '@/app/api/v1/body-weights/route'
import { DELETE as delWeight } from '@/app/api/v1/body-weights/[id]/route'
import { POST as add } from '@/app/api/v1/diary/entries/route'
import { PUT as putTargets } from '@/app/api/v1/me/targets/route'
import { GET as listTokens, POST as createToken } from '@/app/api/v1/me/tokens/route'
import { DELETE as revoke } from '@/app/api/v1/me/tokens/[id]/route'
import { GET as summary } from '@/app/api/v1/integration/summary/route'
import { GET as me } from '@/app/api/v1/me/route'
import { isoWeek } from '@/modules/analytics/service'

let h: Awaited<ReturnType<typeof freshDb>>
let alice: Awaited<ReturnType<typeof signUp>>
let bob: Awaited<ReturnType<typeof signUp>>

const quick = (cookie: string, date: string, nutrients: Record<string, number>, mealSlot = 'lunch') =>
  call(add, 'POST', '/x', { cookie, body: { date, mealSlot, custom: { name: 'Meal', nutrients }, amount: 1, unit: 'serving', sourceKind: 'custom' } })

beforeAll(async () => {
  h = await freshDb()
  alice = await signUp('alice')
  bob = await signUp('bob')
  await call(putTargets, 'PUT', '/x', { cookie: alice.cookie, body: { effectiveFrom: '2026-09-01', targets: { energy: 2400, protein: 160 } } })
  await quick(alice.cookie, '2026-10-05', { energy: 2000, protein: 150, carbohydrate: 200, fat: 60 })
  await quick(alice.cookie, '2026-10-05', { energy: 500, protein: 30, carbohydrate: 50, fat: 20 }, 'dinner')
  await quick(alice.cookie, '2026-10-06', { energy: 1800, protein: 120 }) // no carbs/fat known
  await quick(alice.cookie, '2026-10-06', { protein: 20 }, 'snacks') // energy unknown -> incomplete day
  await quick(alice.cookie, '2026-10-08', { energy: 2200, protein: 140, carbohydrate: 220, fat: 70 })
  await quick(bob.cookie, '2026-10-05', { energy: 9999 })
})
afterAll(() => h.close())

describe('history', () => {
  it('returns every day in the range with logged/incomplete markers and targets', async () => {
    const r = await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2026-10-04&to=2026-10-08', { cookie: alice.cookie })
    expect(r.status).toBe(200)
    const days = r.json.days
    expect(days.map((d: { date: string }) => d.date)).toEqual(['2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07', '2026-10-08'])
    expect(days[0].logged).toBe(false)
    expect(days[1].food.energy).toBe(2500)
    expect(days[1].meals).toBe(2)
    expect(days[1].incomplete).toBe(false)
    expect(days[1].targets).toEqual({ energy: 2400, protein: 160 })
    expect(days[2].incomplete).toBe(true)
    expect(days[2].partial).toContain('energy')
    expect(r.json.consistency).toMatchObject({ days: 5, loggedDays: 3, currentStreak: 1, incompleteDays: 1 })
  })
  it('does not reset the streak while the last day of the range is still empty', async () => {
    const r = await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2026-10-04&to=2026-10-09', { cookie: alice.cookie })
    expect(r.json.consistency.currentStreak).toBe(1)
    const gap = await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2026-10-04&to=2026-10-10', { cookie: alice.cookie })
    expect(gap.json.consistency.currentStreak).toBe(0)
  })
  it('averages over logged days only and labels them', async () => {
    const r = await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2026-10-05&to=2026-10-11', { cookie: alice.cookie })
    const week = r.json.weeks.find((w: { period: string }) => w.period === '2026-W41')
    expect(week.days).toBe(7)
    expect(week.loggedDays).toBe(3)
    expect(week.incompleteDays).toBe(1)
    expect(week.average.energy).toBeCloseTo((2500 + 1800 + 2200) / 3)
    expect(r.json.months[0].period).toBe('2026-10')
  })
  it('isolates users and validates ranges', async () => {
    const r = await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2026-10-05&to=2026-10-05', { cookie: bob.cookie })
    expect(r.json.days[0].food.energy).toBe(9999)
    expect((await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2026-10-09&to=2026-10-01', { cookie: alice.cookie })).status).toBe(400)
    expect((await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2020-01-01&to=2026-01-01', { cookie: alice.cookie })).status).toBe(400)
  })
  it('computes ISO weeks', () => {
    expect(isoWeek('2026-10-05')).toBe('2026-W41')
    expect(isoWeek('2026-01-01')).toBe('2026-W01')
    expect(isoWeek('2027-01-01')).toBe('2026-W53')
  })
})

describe('rings', () => {
  it('gives energy and macros per day against that day\'s targets', async () => {
    const r = await call(ringsRoute, 'GET', '/api/v1/analytics/rings?from=2026-10-04&to=2026-10-06', { cookie: alice.cookie })
    expect(r.status).toBe(200)
    const [d4, d5, d6] = r.json.days
    expect(d4).toMatchObject({ date: '2026-10-04', logged: false, values: {}, targets: { energy: 2400, protein: 160 } })
    expect(d5).toMatchObject({ logged: true, values: { energy: 2500, protein: 180, carbohydrate: 250, fat: 80 }, partial: [] })
    // the snack without energy makes the day's energy a lower bound
    expect(d6.values).toMatchObject({ energy: 1800, protein: 140 })
    expect(d6.partial).toContain('energy')
    const other = await call(ringsRoute, 'GET', '/api/v1/analytics/rings?from=2026-10-05&to=2026-10-05', { cookie: bob.cookie })
    expect(other.json.days[0]).toMatchObject({ values: { energy: 9999 }, targets: {} })
    // days before the first targets are measured against those first targets
    const early = await call(ringsRoute, 'GET', '/api/v1/analytics/rings?from=2026-08-30&to=2026-08-30', { cookie: alice.cookie })
    expect(early.json.days[0].targets).toEqual({ energy: 2400, protein: 160 })
  })
})

describe('body weight', () => {
  it('upserts one value per day and deletes', async () => {
    await call(addWeight, 'POST', '/x', { cookie: alice.cookie, body: { date: '2026-10-05', weightKg: 82.4 } })
    const second = await call(addWeight, 'POST', '/x', { cookie: alice.cookie, body: { date: '2026-10-05', weightKg: 82.1 } })
    await call(addWeight, 'POST', '/x', { cookie: alice.cookie, body: { date: '2026-10-07', weightKg: 81.9 } })
    const list = await call(weights, 'GET', '/api/v1/body-weights?from=2026-10-01&to=2026-10-31', { cookie: alice.cookie })
    expect(list.json.items.map((w: { weightKg: number }) => w.weightKg)).toEqual([82.1, 81.9])
    expect((await call(delWeight, 'DELETE', '/x', { cookie: bob.cookie, params: { id: second.json.item.id } })).status).toBe(404)
    expect((await call(addWeight, 'POST', '/x', { cookie: alice.cookie, body: { date: '2026-10-05', weightKg: 5 } })).status).toBe(400)
  })
})

describe('integration tokens (future openGym link)', () => {
  it('a scoped token reads the summary and nothing else', async () => {
    const c = await call(createToken, 'POST', '/x', { cookie: alice.cookie, body: { name: 'openGym', scopes: ['summary:read'] } })
    expect(c.status).toBe(201)
    const token = c.json.token as string
    expect(token.startsWith('on_')).toBe(true)
    const list = await call(listTokens, 'GET', '/x', { cookie: alice.cookie })
    expect(JSON.stringify(list.json)).not.toContain(token)
    expect(list.json.items[0].hint).toBe(token.slice(-4))

    const auth = { authorization: `Bearer ${token}` }
    const s = await call(summary, 'GET', '/api/v1/integration/summary?from=2026-10-05&to=2026-10-08', { headers: auth })
    expect(s.status).toBe(200)
    expect(s.json.schema).toBe('opennutrition.summary.v1')
    expect(s.json.days.map((d: { date: string }) => d.date)).toEqual(['2026-10-05', '2026-10-06', '2026-10-08'])
    expect(s.json.days[1].complete).toBe(false)
    expect(s.json.bodyWeights.length).toBe(2)
    expect(JSON.stringify(s.json)).not.toContain('"Meal"') // no individual foods (proteinMeals is a count)

    expect((await call(me, 'GET', '/x', { headers: auth })).status).toBe(403)
    expect((await call(createToken, 'POST', '/x', { headers: auth, body: { name: 'escalate', scopes: ['summary:read'] } })).status).toBe(403)

    await call(revoke, 'DELETE', '/x', { cookie: alice.cookie, params: { id: c.json.record.id } })
    expect((await call(summary, 'GET', '/api/v1/integration/summary?from=2026-10-05&to=2026-10-08', { headers: auth })).status).toBe(401)
  })
  it('rejects unknown scopes and forged tokens', async () => {
    expect((await call(createToken, 'POST', '/x', { cookie: alice.cookie, body: { name: 'x', scopes: ['account:write'] } })).status).toBe(400)
    expect((await call(summary, 'GET', '/api/v1/integration/summary?from=2026-10-05&to=2026-10-08', { headers: { authorization: 'Bearer on_forged' } })).status).toBe(401)
  })
})

describe('history over a year', () => {
  it('gives every day of the year and the same totals as a short range', async () => {
    const year = await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2025-10-09&to=2026-10-08', { cookie: alice.cookie })
    const week = await call(historyRoute, 'GET', '/api/v1/analytics/history?from=2026-10-04&to=2026-10-08', { cookie: alice.cookie })
    expect(year.status).toBe(200)
    expect(year.json.days).toHaveLength(365)
    const pick = (days: { date: string; food: unknown; logged: boolean }[]) => days.filter((d) => d.logged).map((d) => [d.date, d.food])
    expect(pick(year.json.days)).toEqual(pick(week.json.days))
  })
})
