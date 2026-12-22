// The tools an AI assistant gets over MCP (src/app/api/mcp/route.ts): look at a diary day, search
// the catalogue, log what was eaten, correct or remove an entry. Every tool goes through the same
// services as the app's own screens, as the person the token belongs to.
import { z } from 'zod'
import type { Db } from '@/db'
import { localName } from '@/i18n/locales'
import type { NutrientMap } from '@/lib/nutrients/registry'
import { ConversionError } from '@/lib/nutrients/units'
import { HttpError } from '@/server/http'
import { ASSISTANT_SCOPE, type User } from '@/server/session'
import { dayTargetsResolver } from '../account/dayTargets'
import { targetHistory, targetsOn } from '../account/service'
import { addEntry, deleteEntry, DRINKS_SLOT, getDay, recentFoods, updateEntry, type DiaryEntry } from '../diary/service'
import { searchExternal, searchFoods, searchSchema, type Food } from '../foods/service'
import type { Scope } from '../integration/service'
import { isTimeZone, localNow } from '../push/service'

export interface ToolCtx {
  db: Db
  user: User
  /** the caller's own `Authorization` header, for the `api` tool: it calls the app's routes as that token */
  authorization?: string
}

interface Tool {
  name: string
  scope: Scope
  title: string
  description: string
  /** JSON Schema of the arguments, for the assistant. The zod schema below is what is enforced. */
  input: (user: User) => Record<string, unknown>
  args: (user: User) => z.ZodType
  readOnly: boolean
  destructive?: boolean
  run: (ctx: ToolCtx, args: never) => Promise<unknown>
}

const r1 = (n: number | undefined) => (n === undefined ? undefined : Math.round(n * 10) / 10)

/** Energy and macros of a nutrient map, in the words an assistant expects. */
function macros(n: NutrientMap) {
  return { kcal: n.energy === undefined ? undefined : Math.round(n.energy), protein_g: r1(n.protein), carbs_g: r1(n.carbohydrate), fat_g: r1(n.fat), fibre_g: r1(n.fibre) }
}

/** The person's diary day right now: their time zone and the hour their day starts. */
export function today(user: User, now = new Date()): string {
  const tz = user.settings.timezone && isTimeZone(user.settings.timezone) ? user.settings.timezone : 'Europe/Zurich'
  return localNow(now, tz, user.settings.dayStartHour ?? 0).date
}

const mealIds = (user: User) => [...user.settings.mealSlots.map((s) => s.id), DRINKS_SLOT]

const dateProp = { type: 'string', description: 'Diary day as YYYY-MM-DD. Leave out for today.' }
const mealProp = (user: User) => ({ type: 'string', enum: mealIds(user), description: 'The meal it belongs to. Ask the person when it is not clear from what they said or the time of day.' })
const dateArg = z.iso.date().optional()
const mealArg = (user: User) => z.enum(mealIds(user) as [string, ...string[]])

function entryView(e: Pick<DiaryEntry, 'id' | 'name' | 'brand' | 'amount' | 'unit' | 'mealSlot' | 'nutrients' | 'estimated' | 'equivalentQuantity' | 'equivalentUnit' | 'note'>) {
  return {
    entry_id: e.id,
    name: e.name,
    ...(e.brand ? { brand: e.brand } : {}),
    meal: e.mealSlot,
    amount: e.amount,
    unit: e.unit,
    ...(e.equivalentQuantity && e.equivalentUnit && e.equivalentUnit !== e.unit ? { equals: `${Math.round(e.equivalentQuantity)} ${e.equivalentUnit}` } : {}),
    ...macros(e.nutrients),
    ...(e.estimated ? { estimated: true } : {}),
    ...(e.note ? { note: e.note } : {}),
  }
}

function foodView(f: Food, user: User, last?: { amount: number; unit: string; mealSlot: string }) {
  return {
    food_id: f.id,
    name: localName(f.names, user.locale) ?? f.name,
    ...(f.brand ? { brand: f.brand } : {}),
    source: f.source,
    per: f.basisUnit === 'serving' ? '1 serving' : `100 ${f.basisUnit}`,
    ...macros(f.nutrients),
    // what `unit` may be besides g or ml: one of the food's own portions
    portions: f.servings.map((s) => ({ unit: `serving:${s.id}`, label: s.label, is: `${s.quantity} ${s.unit}` })),
    ...(last ? { last_logged: { amount: last.amount, unit: last.unit, meal: last.mealSlot } } : {}),
  }
}

async function dayView({ db, user }: ToolCtx, date: string) {
  const day = await getDay(db, user, date)
  const targets = (await dayTargetsResolver(db, user))(targetsOn(await targetHistory(db, user.id), date), date).targets as Record<string, number> | null
  const total = day.totals.combined.totals
  const left = (code: 'energy' | 'protein' | 'carbohydrate' | 'fat') => (targets?.[code] === undefined || targets[code] === null ? undefined : Math.round(targets[code] - (total[code] ?? 0)))
  return {
    date,
    meals: [
      ...day.meals.map((m) => ({ meal: m.id, name: m.name, ...macros(m.subtotal.totals), entries: m.entries.map((e) => entryView(e as DiaryEntry)) })),
      { meal: DRINKS_SLOT, name: 'Drinks', ...macros(day.drinks.subtotal.totals), entries: day.drinks.entries.map((e) => entryView(e as unknown as DiaryEntry)) },
    ].filter((m) => m.entries.length),
    total: macros(total),
    water_ml: day.drinks.ml,
    ...(targets ? { target: macros({ energy: targets.energy, protein: targets.protein, carbohydrate: targets.carbohydrate, fat: targets.fat, fibre: targets.fibre } as NutrientMap) } : {}),
    ...(targets ? { left: { kcal: left('energy'), protein_g: left('protein'), carbs_g: left('carbohydrate'), fat_g: left('fat') } } : {}),
    ...(day.note ? { note: day.note } : {}),
  }
}

/** What a write answers: the entry as saved and where the day now stands. */
async function afterWrite(ctx: ToolCtx, entry: DiaryEntry) {
  const day = await dayView(ctx, entry.date)
  return { logged: entryView(entry), date: entry.date, day_total: day.total, ...(day.left ? { day_left: day.left } : {}) }
}


/**
 * What the `api` tool can reach, told to the assistant on request. Kept short on purpose: the
 * routes answer a wrong body with the fields they expect, so the assistant can correct itself.
 */
export const API_GUIDE = `openNutrition's own API, for what the other tools do not cover. Call it with the api tool:
method, path (starts with /api/v1/), query (object) and body (object). Dates are YYYY-MM-DD, ids are UUIDs.
A wrong body answers 400 with the fields that are wrong. Only the paths below are open to you.

SUPPLEMENTS
- GET /api/v1/stack?date=  the person's own supplements (their "stack") with schedule and what was taken that day
- GET /api/v1/supplements?q=creatine  search the supplement catalogue (items[].id)
- POST /api/v1/intakes {supplementId, servings, date, notes?}  log a dose (servings: 1 = one serving of the label)
- GET /api/v1/intakes?from=&to=  doses taken; DELETE /api/v1/intakes/{id}
- POST /api/v1/stack {supplementId, schedule?: {times: ["08:00"], days: [0..6], servings}, favourite?}  add to the stack
- PATCH /api/v1/stack/{id} {schedule?, active?, notes?}; DELETE /api/v1/stack/{id}
- POST /api/v1/supplements {name, brand?, category, form, servingQuantity, servingUnit, ingredients: [{name, amount, unit, amountBasis: "nutrient"|"compound"|"ingredient"}]}  a product of their own
  category: creatine|protein|preworkout|electrolyte|vitamin|mineral|multivitamin|omega3|other; form: powder|capsule|tablet|softgel|liquid|gummy|other
  To log "creatine, magnesium, omega 3, vitamin D": read the stack first; what is in it is what they take. Otherwise search.

PORTIONS OF A FOOD
- GET /api/v1/me/servings  all of the person's own portions (each with its foodId)
- POST /api/v1/me/servings {foodId, label, quantity, unit: "g"|"ml"}  "my slice is 25 g"; then log_food takes unit "serving:<its id>"
- DELETE /api/v1/me/servings/{id}
- GET /api/v1/foods/{id}  one food in full (all nutrients, portions)
- POST /api/v1/foods {name, brand?, basisUnit: "g"|"ml", nutrients: {energy, protein, carbohydrate, fat, ...} per 100, servings: [{label, quantity, unit}]}  a food of their own

FAVOURITES AND MEALS
- GET /api/v1/favourites; PUT or DELETE /api/v1/favourites/{foodId}
- GET /api/v1/foods/frequent, GET /api/v1/foods/recent
- GET /api/v1/saved-meals; POST /api/v1/saved-meals/{id}/log {date, mealSlot}  log a saved meal in one go
- POST /api/v1/diary/copy {fromDate, toDate, fromMeal?, toMeal?}  repeat a meal or a whole day
- PUT /api/v1/diary/{date}/note {text}
- GET /api/v1/recipes, GET /api/v1/recipes/{id}

BODY AND TARGETS
- GET /api/v1/body-weights?from=&to=; POST /api/v1/body-weights {date, weightKg}; DELETE /api/v1/body-weights/{id}
- GET /api/v1/measurements?from=&to=; POST /api/v1/measurements {date, kind, value}
- GET /api/v1/me/targets?date=; PUT /api/v1/me/targets {effectiveFrom, targets: {energy, protein, carbohydrate, fat, fibre}}
  Change targets only when the person asks for exactly that.

READ ONLY
- GET /api/v1/me  profile and settings (meal names, units, time zone)
- GET /api/v1/analytics/history?from=&to=  each day's totals against its targets
- GET /api/v1/analytics/nutrients?from=&to=  micronutrients over a range
- GET /api/v1/integration/opengym/training?from=&to=  training days and sessions from openGym, when linked

Closed to you: the account (sign-in, password, tokens, settings), exports and imports, admin, photo analysis.`

const API_MAX_ANSWER = 24_000
/** The app's own address, from inside the server: the api tool calls it like any other client. */
const selfOrigin = () => `http://127.0.0.1:${process.env.PORT ?? 3000}`

async function callApi(ctx: ToolCtx, a: { method: string; path: string; query?: Record<string, string | number | boolean>; body?: unknown }) {
  if (!ctx.authorization) throw new HttpError(400, 'no_token', 'This call carries no token')
  const url = new URL(selfOrigin() + a.path)
  // the path is what was asked for, nothing a URL parser made of it
  if (url.pathname !== a.path) throw new HttpError(400, 'bad_path', 'Give the plain path, without query, dots or encoded characters')
  for (const [k, v] of Object.entries(a.query ?? {})) url.searchParams.set(k, String(v))
  const res = await fetch(url, {
    method: a.method,
    headers: { authorization: ctx.authorization, ...(a.body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: a.body === undefined ? undefined : JSON.stringify(a.body),
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  })
  const text = await res.text()
  let data: unknown = text
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    // not JSON (a file, a redirect): the text as it is
  }
  const out = { status: res.status, body: data }
  const size = JSON.stringify(out).length
  return size > API_MAX_ANSWER ? { status: res.status, truncated: true, note: `The answer has ${size} characters, too many to return. Ask for less: a shorter date range, a smaller pageSize, one item by id.`, body: JSON.stringify(data).slice(0, API_MAX_ANSWER) } : out
}

export const TOOLS: Tool[] = [
  {
    name: 'get_day',
    scope: 'diary:read',
    title: 'Diary day',
    description: 'What was logged on a day: every entry per meal with its id, energy and macros, the day total, the targets and what is left of them.',
    readOnly: true,
    input: () => ({ type: 'object', properties: { date: dateProp } }),
    args: () => z.object({ date: dateArg }),
    run: (ctx, a: { date?: string }) => dayView(ctx, a.date ?? today(ctx.user)),
  },
  {
    name: 'search_foods',
    scope: 'diary:read',
    title: 'Search foods',
    description:
      'Search the food catalogue of this server by name or brand, in any language. Answers foods with their id, energy and macros per 100 g, 100 ml or serving, and the portions they know (to log "1 slice" or "1 cup" instead of grams). With online the search also asks Open Food Facts for packaged products; use that only when the catalogue has no good match, it is slow and limited.',
    readOnly: true,
    input: () => ({
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'A food or product, e.g. "Haferflocken", "skyr", "Coca-Cola Zero".' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'How many results (default 8).' },
        online: { type: 'boolean', description: 'Also search Open Food Facts (packaged products).' },
      },
    }),
    args: () => z.object({ query: z.string().trim().min(1).max(120), limit: z.number().int().min(1).max(20).default(8), online: z.boolean().default(false) }),
    run: async ({ db, user }, a: { query: string; limit: number; online: boolean }) => {
      const local = (await searchFoods(db, user.id, searchSchema.parse({ q: a.query, pageSize: a.limit }), user.locale)).items
      let online: Food[] = []
      let onlineError: string | undefined
      if (a.online) {
        try {
          online = (await searchExternal(db, user.id, 'off', a.query)).filter((f) => !local.some((l) => l.id === f.id)).slice(0, a.limit)
        } catch (e) {
          if (!(e instanceof HttpError)) throw e
          onlineError = e.message
        }
      }
      return { foods: [...local, ...online].map((f) => foodView(f, user)), ...(onlineError ? { online_error: onlineError } : {}) }
    },
  },
  {
    name: 'recent_foods',
    scope: 'diary:read',
    title: 'Recently eaten',
    description: 'The foods this person logged lately, newest first, each with the amount and meal it was last logged with. Look here first for "the usual" or a food they eat often.',
    readOnly: true,
    input: () => ({ type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 40, description: 'How many (default 20).' } } }),
    args: () => z.object({ limit: z.number().int().min(1).max(40).default(20) }),
    run: async ({ db, user }, a: { limit: number }) => ({ foods: (await recentFoods(db, user.id, a.limit)).map((f) => foodView(f as unknown as Food, user, f.last)) }),
  },
  {
    name: 'log_food',
    scope: 'diary:write',
    title: 'Log a food',
    description:
      'Add a food from the catalogue (food_id from search_foods or recent_foods) to the diary. The amount is in g or ml, or in one of the food\'s own portions ("serving:<id>" as listed under portions). Ask the person how much they had when they did not say and no portion fits; do not invent an amount silently. If you estimated the amount, set estimated.',
    readOnly: false,
    input: (user) => ({
      type: 'object',
      required: ['food_id', 'amount', 'meal'],
      properties: {
        food_id: { type: 'string', description: 'The food\'s id.' },
        amount: { type: 'number', exclusiveMinimum: 0, description: 'How much, in `unit`.' },
        unit: { type: 'string', description: 'g (default), ml, kg, l, cup, tbsp, tsp, oz, or "serving:<id>" for one of the food\'s portions.' },
        meal: mealProp(user),
        date: dateProp,
        estimated: { type: 'boolean', description: 'True when the amount is your guess, not what the person said.' },
        note: { type: 'string', description: 'A short note on the entry (optional).' },
      },
    }),
    args: (user) =>
      z.object({ food_id: z.uuid(), amount: z.number().positive().max(100000), unit: z.string().min(1).max(64).default('g'), meal: mealArg(user), date: dateArg, estimated: z.boolean().default(false), note: z.string().max(500).optional() }),
    run: async (ctx, a: { food_id: string; amount: number; unit: string; meal: string; date?: string; estimated: boolean; note?: string }) =>
      afterWrite(
        ctx,
        await addEntry(ctx.db, ctx.user, { date: a.date ?? today(ctx.user), mealSlot: a.meal, amount: a.amount, unit: a.unit, sourceKind: a.meal === DRINKS_SLOT ? 'drink' : 'search', foodId: a.food_id, estimated: a.estimated, note: a.note ?? null }),
      ),
  },
  {
    name: 'log_custom',
    scope: 'diary:write',
    title: 'Log something that is not in the catalogue',
    description:
      'Add an entry by name with its energy and macros for the whole portion eaten: a restaurant dish, something home-made, a product whose label the person read out. Use it when search_foods has no fitting food, or when the person gives the numbers themselves. When you work the numbers out yourself, ask first for what you need (what is in it, how big the portion was) and leave estimated on.',
    readOnly: false,
    input: (user) => ({
      type: 'object',
      required: ['name', 'kcal', 'meal'],
      properties: {
        name: { type: 'string', description: 'What it was, as it should read in the diary, e.g. "Döner mit Kalb, groß".' },
        kcal: { type: 'number', minimum: 0, description: 'Energy of the whole portion in kcal.' },
        protein_g: { type: 'number', minimum: 0 },
        carbs_g: { type: 'number', minimum: 0 },
        fat_g: { type: 'number', minimum: 0 },
        fibre_g: { type: 'number', minimum: 0 },
        sugars_g: { type: 'number', minimum: 0 },
        saturated_fat_g: { type: 'number', minimum: 0 },
        meal: mealProp(user),
        date: dateProp,
        estimated: { type: 'boolean', description: 'False only when the numbers come from the person or a label (default true).' },
        note: { type: 'string', description: 'A short note, e.g. what the estimate assumes (optional).' },
      },
    }),
    args: (user) => {
      const g = z.number().min(0).max(100000).optional()
      return z.object({ name: z.string().trim().min(1).max(200), kcal: z.number().min(0).max(100000), protein_g: g, carbs_g: g, fat_g: g, fibre_g: g, sugars_g: g, saturated_fat_g: g, meal: mealArg(user), date: dateArg, estimated: z.boolean().default(true), note: z.string().max(500).optional() })
    },
    run: async (ctx, a: { name: string; kcal: number; protein_g?: number; carbs_g?: number; fat_g?: number; fibre_g?: number; sugars_g?: number; saturated_fat_g?: number; meal: string; date?: string; estimated: boolean; note?: string }) => {
      const given = { energy: a.kcal, protein: a.protein_g, carbohydrate: a.carbs_g, fat: a.fat_g, fibre: a.fibre_g, sugars: a.sugars_g, saturated_fat: a.saturated_fat_g }
      const nutrients = Object.fromEntries(Object.entries(given).filter(([, v]) => v !== undefined)) as Record<string, number>
      return afterWrite(ctx, await addEntry(ctx.db, ctx.user, { date: a.date ?? today(ctx.user), mealSlot: a.meal, amount: 1, unit: 'serving', sourceKind: 'custom', custom: { name: a.name, nutrients }, estimated: a.estimated, note: a.note ?? null }))
    },
  },
  {
    name: 'update_entry',
    scope: 'diary:write',
    title: 'Change an entry',
    description: 'Correct a diary entry (entry_id from get_day or from the answer of a log tool): another amount or unit, another meal, another day, or its note.',
    readOnly: false,
    input: (user) => ({
      type: 'object',
      required: ['entry_id'],
      properties: {
        entry_id: { type: 'string' },
        amount: { type: 'number', exclusiveMinimum: 0 },
        unit: { type: 'string', description: 'As in log_food.' },
        meal: mealProp(user),
        date: { type: 'string', description: 'Move it to this day, YYYY-MM-DD.' },
        note: { type: 'string' },
      },
    }),
    args: (user) => z.object({ entry_id: z.uuid(), amount: z.number().positive().max(100000).optional(), unit: z.string().min(1).max(64).optional(), meal: mealArg(user).optional(), date: dateArg, note: z.string().max(500).optional() }),
    run: async (ctx, a: { entry_id: string; amount?: number; unit?: string; meal?: string; date?: string; note?: string }) => {
      const e = await updateEntry(ctx.db, ctx.user, a.entry_id, { amount: a.amount, unit: a.unit, mealSlot: a.meal, date: a.date, note: a.note })
      const { logged, ...rest } = await afterWrite(ctx, e)
      return { entry: logged, ...rest }
    },
  },
  {
    name: 'delete_entry',
    scope: 'diary:write',
    title: 'Remove an entry',
    description: 'Remove a diary entry for good. Only when the person asked for it, or to take back an entry you just logged by mistake.',
    readOnly: false,
    destructive: true,
    input: () => ({ type: 'object', required: ['entry_id'], properties: { entry_id: { type: 'string' } } }),
    args: () => z.object({ entry_id: z.uuid() }),
    run: async ({ db, user }, a: { entry_id: string }) => {
      await deleteEntry(db, user.id, a.entry_id)
      return { deleted: a.entry_id }
    },
  },
  {
    name: 'api_guide',
    scope: ASSISTANT_SCOPE,
    title: 'What else the app can do',
    description: 'The list of openNutrition routes the api tool can call, for everything the other tools do not cover: supplements, a person\'s own portions of a food, favourites, saved meals, body weight, targets, statistics. Read it once before the first api call.',
    readOnly: true,
    input: () => ({ type: 'object', properties: {} }),
    args: () => z.object({}),
    run: async () => API_GUIDE,
  },
  {
    name: 'api',
    scope: ASSISTANT_SCOPE,
    title: 'Call the app',
    description:
      'Call one of openNutrition\'s own routes as the person (see api_guide for the routes and their bodies). Use it for supplements, portions, favourites, saved meals, body weight and targets. For looking at a day and logging food, the tools made for that (get_day, log_food, log_custom) are shorter and safer. Answers the HTTP status and the JSON body; a 400 names the fields that are wrong, a 403 means the route is closed to an assistant.',
    readOnly: false,
    destructive: true,
    input: () => ({
      type: 'object',
      required: ['method', 'path'],
      properties: {
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] },
        path: { type: 'string', description: 'The route, e.g. /api/v1/intakes. No query string in it.' },
        query: { type: 'object', description: 'Query parameters, e.g. {"date": "2026-12-22"}.', additionalProperties: { type: ['string', 'number', 'boolean'] } },
        body: { type: 'object', description: 'JSON body for POST, PUT and PATCH.' },
      },
    }),
    args: () =>
      z.object({
        method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']),
        path: z.string().max(300).regex(/^\/api\/v1\/[A-Za-z0-9_\-/:.]+$/, 'A path under /api/v1/, without a query string'),
        query: z.record(z.string(), z.union([z.string().max(300), z.number(), z.boolean()])).optional(),
        body: z.record(z.string(), z.unknown()).optional(),
      }),
    run: (ctx, a: { method: string; path: string; query?: Record<string, string | number | boolean>; body?: Record<string, unknown> }) => callApi(ctx, a),
  },
]

/** The tools a token may use. The assistant's scope carries the diary tools with it. */
export function toolsFor(scopes: string[]): Tool[] {
  return TOOLS.filter((t) => scopes.includes(t.scope) || scopes.includes(ASSISTANT_SCOPE))
}

/** What the assistant is told once, when it connects. */
export const INSTRUCTIONS = [
  'openNutrition is the person\'s own food diary: what they ate per meal, with energy and macros, against their daily targets.',
  'To log what they ate: find each food with recent_foods (things they eat often) or search_foods, then log_food with its id and the amount. A dish or product the catalogue does not have goes in with log_custom, as one entry with the numbers for the whole portion.',
  'Ask before you log when something that changes the numbers is missing: how much (grams, pieces, a portion size), which variant (whole or skimmed, with or without oil, sauce, a drink with it), or which meal when neither the words nor the time of day say it. One short question with the missing points is enough; do not ask about what a sensible default covers.',
  'Never guess silently: when you had to assume an amount or work out the numbers yourself, set estimated and say in your answer what you assumed.',
  'A day is today unless the person names another. After logging, tell them briefly what went in and what is left of the day\'s targets (the answer of each log tool has both).',
  'Supplements, a portion of their own ("my slice is 25 g"), favourites, saved meals, body weight and targets go through the api tool; read api_guide first. Take the supplements they name from their stack.',
  'A tool that is missing was not granted: the person chooses in openNutrition\'s settings what a token may do.',
].join('\n')

/** A tool's failure in words the assistant can act on, or null for what is not the caller's fault. */
export function toolError(e: unknown): string | null {
  if (e instanceof z.ZodError) return 'Invalid arguments: ' + e.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ')
  if (e instanceof ConversionError) return `${e.message}. Use g or ml, or one of the food's portions (serving:<id>).`
  if (e instanceof HttpError && e.status < 500) return e.message
  return null
}
