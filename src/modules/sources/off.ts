// Open Food Facts: packaged foods, brands, barcodes, label nutrients.
// Data: ODbL 1.0 (attribution + share-alike for the database). Images: CC BY-SA 3.0.
// API etiquette (https://openfoodfacts.github.io/openfoodfacts-server/api/): send a descriptive
// User-Agent, at most 15 product reads/min and 10 searches/min per address. ProviderThrottle enforces that
// (OFF_READS_PER_MINUTE, OFF_SEARCHES_PER_MINUTE).

import { allBarcodeKeys, normalizeBarcode } from '@/lib/barcode'
import { energyLooksInconsistent } from '@/lib/nutrients/calc'
import type { NutrientCode, NutrientFlags, NutrientMap } from '@/lib/nutrients/registry'
import type { Serving } from '@/lib/nutrients/calc'
import { config } from '@/server/config'
import { fetchJson, ProviderThrottle } from './http'
import { LICENSES } from './licenses'
import type { FoodSourceAdapter, NormalizedFood } from './types'
import { ProviderError } from './types'
import { allergensFromTags } from '@/lib/allergens'
import type { FoodScores } from '@/db/schema'
import { SODIUM_TO_SALT } from '@/lib/nutrients/units'

/** OFF nutriment key -> [our code, factor from OFF's stored unit]. OFF stores _100g values in grams (energy in kcal/kJ). */
const OFF_MAP: Record<string, [NutrientCode, number]> = {
  proteins: ['protein', 1],
  carbohydrates: ['carbohydrate', 1],
  sugars: ['sugars', 1],
  starch: ['starch', 1],
  fat: ['fat', 1],
  'saturated-fat': ['saturated_fat', 1],
  'monounsaturated-fat': ['monounsaturated_fat', 1],
  'polyunsaturated-fat': ['polyunsaturated_fat', 1],
  'trans-fat': ['trans_fat', 1],
  'alpha-linolenic-acid': ['omega3_ala', 1],
  'eicosapentaenoic-acid': ['omega3_epa', 1e3],
  'docosahexaenoic-acid': ['omega3_dha', 1e3],
  cholesterol: ['cholesterol', 1e3],
  fiber: ['fibre', 1],
  sodium: ['sodium', 1e3],
  potassium: ['potassium', 1e3],
  calcium: ['calcium', 1e3],
  magnesium: ['magnesium', 1e3],
  phosphorus: ['phosphorus', 1e3],
  iron: ['iron', 1e3],
  zinc: ['zinc', 1e3],
  copper: ['copper', 1e3],
  manganese: ['manganese', 1e3],
  selenium: ['selenium', 1e6],
  iodine: ['iodine', 1e6],
  'vitamin-a': ['vitamin_a', 1e6],
  'vitamin-b1': ['vitamin_b1', 1e3],
  'vitamin-b2': ['vitamin_b2', 1e3],
  'vitamin-pp': ['vitamin_b3', 1e3],
  'pantothenic-acid': ['vitamin_b5', 1e3],
  'vitamin-b6': ['vitamin_b6', 1e3],
  biotin: ['vitamin_b7', 1e6],
  'vitamin-b9': ['vitamin_b9', 1e6],
  'vitamin-b12': ['vitamin_b12', 1e6],
  'vitamin-c': ['vitamin_c', 1e3],
  'vitamin-d': ['vitamin_d', 1e6],
  'vitamin-e': ['vitamin_e', 1e3],
  'vitamin-k': ['vitamin_k', 1e6],
  caffeine: ['caffeine', 1e3],
}

/** Nutri-Score (a to e) and NOVA processing group (1 to 4) as Open Food Facts computed them. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function offScores(p: any): FoodScores {
  const out: FoodScores = {}
  const g = typeof p.nutriscore_grade === 'string' ? p.nutriscore_grade.toLowerCase() : ''
  if (/^[a-e]$/.test(g)) out.nutriscore = g
  const n = Number(p.nova_group)
  if (Number.isInteger(n) && n >= 1 && n <= 4) out.nova = n
  // only what the label states; an empty list from OFF means "nobody entered it", so it is left out
  const allergens = allergensFromTags(p.allergens_tags)
  if (allergens.length) out.allergens = allergens
  const traces = allergensFromTags(p.traces_tags).filter((a) => !allergens.includes(a))
  if (traces.length) out.traces = traces
  return out
}

export const OFF_FIELDS = [
  'code',
  'product_name',
  'product_name_en',
  'product_name_de',
  'product_name_fr',
  'product_name_it',
  'product_name_es',
  'product_name_pt',
  'product_name_vi',
  'product_name_zh',
  'generic_name',
  'brands',
  'categories_tags',
  'allergens_tags',
  'traces_tags',
  'quantity',
  'product_quantity',
  'product_quantity_unit',
  'serving_size',
  'serving_quantity',
  'serving_quantity_unit',
  'nutriments',
  'nutrition_data_per',
  'image_front_url',
  'ingredients_text',
  'last_modified_t',
  'lang',
  'nutriscore_grade',
  'nova_group',
].join(',')

/* eslint-disable @typescript-eslint/no-explicit-any */
const num = (v: any): number | null => {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : v
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null
}

function readNutrients(nm: Record<string, any>, suffix: '_100g' | '_serving'): { nutrients: NutrientMap; flags: NutrientFlags } {
  const nutrients: NutrientMap = {}
  const flags: NutrientFlags = {}
  for (const [key, [code, f]] of Object.entries(OFF_MAP)) {
    const v = num(nm[key + suffix])
    if (v !== null) nutrients[code] = v * f
  }
  const kcal = num(nm['energy-kcal' + suffix])
  const kj = num(nm['energy-kj' + suffix]) ?? num(nm['energy' + suffix])
  if (kcal !== null) nutrients.energy = kcal
  else if (kj !== null) {
    nutrients.energy = kj / 4.184
    flags.energy = 'derived'
  }
  if (nutrients.sodium === undefined) {
    const salt = num(nm['salt' + suffix])
    if (salt !== null) {
      nutrients.sodium = (salt / SODIUM_TO_SALT) * 1000
      flags.sodium = 'derived'
    }
  }
  return { nutrients, flags }
}

/**
 * The bulk export since 2026 keeps the label values in `nutrition.input_sets` and leaves
 * `nutriments` empty (#34; the live API still fills `nutriments`). This rebuilds the old shape from
 * the label sets: source "packaging", as sold. The per 100 g set (else per 100 ml) gives the
 * `_100g` values and the per serving set the `_serving` ones, both when a label has both: some list
 * one value per 100 g and everything else per serving (#89), and normalizeOffProduct fills the gaps
 * from the serving. OFF's own estimates (source "estimate", and `aggregated_set`, which mixes them
 * in) are not label values and stay out.
 */
export function nutrimentsFromInputSets(p: any): Record<string, number> | null {
  const sets: any[] = Array.isArray(p?.nutrition?.input_sets) ? p.nutrition.input_sets : []
  const label = sets.filter((x) => x && x.source === 'packaging' && (x.preparation ?? 'as_sold') === 'as_sold' && x.nutrients && typeof x.nutrients === 'object')
  const base = label.find((x) => x.per === '100g') ?? label.find((x) => x.per === '100ml')
  const serving = label.find((x) => x.per === 'serving')
  const out: Record<string, number> = {}
  for (const [set, suffix] of [[base, '_100g'], [serving, '_serving']] as const) {
    if (!set) continue
    for (const [name, raw] of Object.entries(set.nutrients as Record<string, any>)) {
      const v = num(raw?.value)
      if (v === null) continue
      const unit = String(raw?.unit ?? 'g').toLowerCase()
      if (name === 'energy-kcal' || unit === 'kcal') out['energy-kcal' + suffix] = v
      else if (name === 'energy-kj' || name === 'energy' || unit === 'kj') out['energy-kj' + suffix] = v
      else out[name + suffix] = unit === 'mg' ? v / 1000 : unit === 'µg' || unit === 'mcg' || unit === 'ug' ? v / 1e6 : v
    }
  }
  return Object.keys(out).length ? out : null
}

function isLiquid(p: any): boolean {
  const u = String(p.product_quantity_unit ?? '').toLowerCase()
  if (u === 'ml' || u === 'l' || u === 'cl') return true
  if (u === 'g' || u === 'kg') return false
  return /\d\s*(ml|cl|dl|l)\b/i.test(String(p.quantity ?? ''))
}

export function normalizeOffProduct(p: any): NormalizedFood | null {
  const code = String(p?.code ?? '')
  const bc = normalizeBarcode(code)
  const name = String(p.product_name || p.product_name_en || p.product_name_de || p.product_name_fr || p.generic_name || '').trim()
  if (!name || !code) return null

  const legacy = p.nutriments && Object.keys(p.nutriments).length ? p.nutriments : null
  const nm = legacy ?? nutrimentsFromInputSets(p) ?? {}
  const liquid = isLiquid(p)
  const baseUnit: 'g' | 'ml' = liquid ? 'ml' : 'g'
  let { nutrients, flags } = readNutrients(nm, '_100g')
  let basisUnit: 'g' | 'ml' | 'serving' = baseUnit
  const quality: string[] = []

  const servingQty = num(p.serving_quantity)
  const servings: Serving[] = []
  if (servingQty && servingQty > 0) {
    servings.push({ id: 'serving', label: String(p.serving_size || `${servingQty} ${baseUnit}`).slice(0, 80), quantity: servingQty, unit: baseUnit })
  }

  const perServing = readNutrients(nm, '_serving')
  if (Object.keys(nutrients).length > 0 && servingQty && servingQty > 0) {
    // a label with one or two values per 100 g and the rest per serving (#89: a milk with only
    // calcium per 100 g lost its energy and macros): the serving fills what the 100 g column lacks
    const f = 100 / servingQty
    let filled = false
    for (const [k, v] of Object.entries(perServing.nutrients)) {
      if (nutrients[k as keyof NutrientMap] !== undefined) continue
      nutrients = { ...nutrients, [k]: (v as number) * f }
      const flag = perServing.flags[k as keyof NutrientFlags]
      if (flag) flags = { ...flags, [k]: flag }
      filled = true
    }
    if (filled) quality.push('filled_from_serving')
  }
  if (Object.keys(nutrients).length === 0) {
    if (Object.keys(perServing.nutrients).length > 0) {
      quality.push('per_serving_only')
      if (servingQty) {
        const f = 100 / servingQty
        nutrients = Object.fromEntries(Object.entries(perServing.nutrients).map(([k, v]) => [k, (v as number) * f]))
        flags = perServing.flags
      } else {
        basisUnit = 'serving'
        nutrients = perServing.nutrients
        flags = perServing.flags
        servings.push({ id: 'serving', label: String(p.serving_size || '1 serving').slice(0, 80), quantity: 1, unit: 'serving' })
      }
    } else quality.push('no_nutrition_data')
  }
  if (energyLooksInconsistent(nutrients)) quality.push('energy_inconsistent')
  // kJ typed as kcal, or a pack's values typed as per 100 g: nothing has more than 900 kcal or 100 g protein in 100 g
  if (basisUnit !== 'serving' && ((nutrients.energy ?? 0) > 900 || (nutrients.protein ?? 0) > 100 || (nutrients.fat ?? 0) > 100 || (nutrients.carbohydrate ?? 0) > 100)) quality.push('implausible')

  const pq = num(p.product_quantity)
  const brand = String(p.brands ?? '').split(',')[0]?.trim() || null
  const category = Array.isArray(p.categories_tags) && p.categories_tags.length ? String(p.categories_tags.at(-1)).replace(/^[a-z]{2}:/, '').replace(/-/g, ' ') : null
  return {
    source: 'off',
    sourceId: code,
    name: name.slice(0, 200),
    // the label's name in each app language, when Open Food Facts has it
    names: Object.fromEntries(
      // Open Food Facts has no zh-Hans or zh-Hant field; product_name_zh is the one Chinese label name it
      // has, in whichever script the label is printed, so both Chinese languages get it
      ([['en', 'en'], ['de', 'de'], ['fr', 'fr'], ['it', 'it'], ['es', 'es'], ['pt', 'pt'], ['vi', 'vi'], ['zh-Hans', 'zh'], ['zh-Hant', 'zh']] as [string, string][])
        .map(([l, off]) => [l, String(p[`product_name_${off}`] ?? '').trim().slice(0, 200)])
        .filter(([, v]) => v),
    ),
    brand: brand?.slice(0, 120) ?? null,
    category,
    barcode: bc?.canonical ?? null,
    barcodeAliases: bc ? allBarcodeKeys(bc) : [],
    basisUnit,
    nutrients,
    nutrientFlags: flags,
    density: null,
    servings,
    defaultServingId: servings[0]?.id ?? null,
    packageQuantity: pq && pq > 0 ? pq : null,
    packageUnit: pq && pq > 0 ? baseUnit : null,
    ingredientsText: p.ingredients_text ? String(p.ingredients_text).slice(0, 4000) : null,
    imageUrl: typeof p.image_front_url === 'string' && p.image_front_url.startsWith('https://') ? p.image_front_url : null,
    imageLicense: p.image_front_url ? LICENSES.off.imageLicense : null,
    license: LICENSES.off.id,
    attribution: LICENSES.off.attribution,
    sourceUrl: `https://world.openfoodfacts.org/product/${encodeURIComponent(code)}`,
    language: typeof p.lang === 'string' ? p.lang : null,
    qualityFlags: quality,
    scores: offScores(p),
    sourceUpdatedAt: num(p.last_modified_t) ? new Date(num(p.last_modified_t)! * 1000) : null,
  }
}

let throttles: { key: string; read: ProviderThrottle; search: ProviderThrottle } | null = null
function offThrottles(reads: number, searches: number) {
  const key = `${reads}/${searches}`
  if (throttles?.key !== key) throttles = { key, read: new ProviderThrottle('Open Food Facts', reads, 60_000), search: new ProviderThrottle('Open Food Facts', searches, 60_000) }
  return throttles
}

const SESSION_TTL_MS = 12 * 3600_000
const SESSION_RETRY_MS = 10 * 60_000
let session: { key: string; cookie: string | null; until: number } | null = null

/** Tests sign in more than once. */
export function resetOffSession() {
  session = null
  throttles = null
}

/**
 * The session cookie of the operator's Open Food Facts account (OFF_USER, OFF_PASSWORD), or null.
 * Open Food Facts calls the session cookie its preferred way to authenticate; a session only works
 * from the address that opened it, which a server always is. Reads need no account, so a sign-in
 * that fails never stops a lookup: the request goes out without a cookie and the sign-in is tried
 * again ten minutes later. The password is sent to OFF_BASE_URL only, over the sign-in form.
 */
export async function offSession(signal?: AbortSignal): Promise<string | null> {
  const c = config()
  if (!c.OFF_USER || !c.OFF_PASSWORD) return null
  const key = `${c.OFF_BASE_URL}|${c.OFF_USER}`
  if (session?.key === key && session.until > Date.now()) return session.cookie
  let cookie: string | null = null
  try {
    const timeout = AbortSignal.timeout(c.OFF_TIMEOUT_MS)
    const res = await fetch(`${c.OFF_BASE_URL}/cgi/session.pl`, {
      method: 'POST',
      headers: { 'User-Agent': c.OFF_USER_AGENT, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ user_id: c.OFF_USER, password: c.OFF_PASSWORD, '.submit': 'Sign-in' }).toString(),
      redirect: 'manual',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    const value = res.headers.getSetCookie().map((line) => line.split(';')[0].trim()).find((pair) => pair.startsWith('session=') && pair.length > 'session='.length)
    cookie = value ?? null
  } catch {
    cookie = null
  }
  session = { key, cookie, until: Date.now() + (cookie ? SESSION_TTL_MS : SESSION_RETRY_MS) }
  return cookie
}

export function offAdapter(): FoodSourceAdapter {
  const c = config()
  const base = { 'User-Agent': c.OFF_USER_AGENT, Accept: 'application/json' }
  const withSession = async (signal?: AbortSignal): Promise<Record<string, string>> => {
    const cookie = await offSession(signal)
    return cookie ? { ...base, Cookie: cookie } : base
  }
  const { read: readThrottle, search: searchThrottle } = offThrottles(c.OFF_READS_PER_MINUTE, c.OFF_SEARCHES_PER_MINUTE)
  return {
    id: 'off',
    name: 'Open Food Facts',
    license: LICENSES.off,
    persistable: true,
    async lookupBarcode(gtin, signal) {
      readThrottle.take()
      const url = `${c.OFF_BASE_URL}/api/v2/product/${encodeURIComponent(gtin)}.json?fields=${OFF_FIELDS}`
      const r = await fetchJson('Open Food Facts', url, { headers: await withSession(signal), signal, timeoutMs: c.OFF_TIMEOUT_MS })
      const data = r.data as any
      if (r.status === 404 || !data || data.status === 0 || !data.product) return null
      return normalizeOffProduct({ ...data.product, code: data.product.code ?? data.code ?? gtin })
    },
    async search(query, opts = {}) {
      searchThrottle.take()
      const u = new URL(`${c.OFF_BASE_URL}/cgi/search.pl`)
      u.searchParams.set('search_terms', query)
      u.searchParams.set('search_simple', '1')
      u.searchParams.set('action', 'process')
      u.searchParams.set('json', '1')
      u.searchParams.set('page', String(opts.page ?? 1))
      u.searchParams.set('page_size', String(Math.min(opts.pageSize ?? 20, 50)))
      u.searchParams.set('fields', OFF_FIELDS)
      if (opts.countryTag) {
        u.searchParams.set('tagtype_0', 'countries')
        u.searchParams.set('tag_contains_0', 'contains')
        u.searchParams.set('tag_0', opts.countryTag)
      }
      const r = await fetchJson('Open Food Facts', u.toString(), { headers: await withSession(opts.signal), signal: opts.signal, timeoutMs: c.OFF_TIMEOUT_MS * 2 })
      const data = r.data as any
      if (!data || !Array.isArray(data.products)) throw new ProviderError('Open Food Facts', 'invalid_response', 'Unexpected search response')
      return data.products.map(normalizeOffProduct).filter((x: NormalizedFood | null): x is NormalizedFood => x !== null)
    },
  }
}
