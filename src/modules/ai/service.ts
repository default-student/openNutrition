// Meal-photo analysis workflow:
//   photo -> provider -> strict schema -> catalogue matches -> editable confirmation -> diary.
// Nothing reaches the diary without the user confirming. Quantities are estimates and every
// entry created from a photo is flagged as estimated. Nutrients come from the catalogue.
// A meal can be several photos (other angles, its parts, its packaging), and the person can
// correct a finished analysis in words: that is a new analysis, asked with the old answer and
// their correction, which replaces the old one once it is done.

import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm'
import { z } from 'zod'
import type { Db } from '@/db'
import { aiAnalyses } from '@/db/schema'
import { config } from '@/server/config'
import { HttpError, notFound } from '@/server/http'
import type { User } from '@/server/session'
import { addEntry, entryDto } from '../diary/service'
import { foodDto, searchFoods, type Food } from '../foods/service'
import { processMealPhoto } from './image'
import { AI_ERROR_STATUS, AiProviderError, providerFor } from './providers'
import { loadAiConfig } from './settings'
import { analysisJsonSchema, mealPrompt, parseAnalysis, MAX_NOTE, MAX_PHOTOS, type AiCandidate } from './schema'

export type Analysis = typeof aiAnalyses.$inferSelect

export interface CandidateWithMatches extends AiCandidate {
  matches: ReturnType<typeof matchDto>[]
}

function matchDto(f: ReturnType<typeof foodDto>) {
  return {
    id: f.id,
    name: f.name,
    brand: f.brand,
    source: f.source,
    basisUnit: f.basisUnit,
    nutrients: f.nutrients,
    density: f.density,
    servings: f.servings,
    defaultServingId: f.defaultServingId,
    packageQuantity: f.packageQuantity,
    packageUnit: f.packageUnit,
    names: f.names,
    completeness: f.completeness,
  }
}

function photoDir(userId: string) {
  return path.join(config().UPLOAD_DIR, 'meal-photos', userId)
}

/**
 * What the `result` column holds. From the start: how many photos the meal has (when more than
 * one) and the correction it was asked with. Once done: what the model found.
 */
export interface AnalysisResult {
  photos?: number
  correction?: string
  previousId?: string
  isFood?: boolean
  uncertainties?: string[]
  candidates?: CandidateWithMatches[]
}

type Stored = Pick<Analysis, 'imagePath' | 'result'>

/** The kept photos of an analysis: the first at `imagePath`, the others beside it as -2, -3, … */
export function photoPaths(a: Stored): string[] {
  if (!a.imagePath) return []
  const n = Math.min(MAX_PHOTOS, Math.max(1, Number((a.result as AnalysisResult | null)?.photos) || 1))
  return Array.from({ length: n }, (_, i) => (i === 0 ? a.imagePath! : a.imagePath!.replace(/\.jpg$/, `-${i + 1}.jpg`)))
}

async function removePhotos(a: Stored) {
  for (const p of photoPaths(a)) await rm(p, { force: true })
}

let pingCache: { at: number; ok: boolean; key: string } | null = null

export async function aiStatus(db: Db, user: User) {
  const p = providerFor((await loadAiConfig(db)).cfg, user.id)
  if (!p) return { enabled: false, available: false, provider: 'none', model: null, thirdParty: false, consentRequired: false, canConfigure: user.role === 'admin' }
  const key = p.id + p.model
  if (!pingCache || pingCache.key !== key || Date.now() - pingCache.at > 30_000) pingCache = { at: Date.now(), ok: await p.ping(AbortSignal.timeout(2500)), key }
  return {
    enabled: true,
    available: pingCache.ok,
    provider: p.id,
    model: p.model,
    thirdParty: p.thirdParty,
    consentRequired: p.thirdParty && !user.settings.aiPhotoConsent,
    canConfigure: user.role === 'admin',
    photoRetentionDays: user.settings.photoRetentionDays,
  }
}

const FILLER = new Set(['and', 'with', 'the', 'raw', 'fresh', 'cooked', 'food', 'dish', 'small', 'large', 'piece', 'slice', 'plain', 'mixed'])
/** Word stems of a food name, so "carrots" still finds "Carrots, raw" and "Karotten" stays apart. */
function stems(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !FILLER.has(w))
    .map((w) => w.slice(0, Math.max(4, w.length - 2)))
}

/** Words that describe a food but never name one: sharing only these ("white") is no match. */
const MODIFIERS = new Set(
  'white brown black green yellow golden dark light whole grain long short cooked boiled steamed fried stir grilled roasted baked braised stewed poached sauteed sliced chopped diced ground dried dry uncooked frozen canned sweet unsweetened lean boneless skinless organic'
    .split(' ')
    .flatMap(stems),
)
const COOKED = /\b(cooked|boiled|steamed|fried|stir|grilled|roasted|baked|braised|stewed|poached|sauteed|prepared)\b/
const DRY = /\b(raw|dry|dried|uncooked)\b/
/** Ready to eat without cooking: a canned staple is soaked, not dry. */
const READY = /\b(canned|drained|jarred)\b/
/** Foods eaten cooked whose dry form weighs about a third as much: dry rice for cooked rice triples the calories. */
const STAPLES = new Set(['rice', 'pasta', 'spaghetti', 'macaroni', 'noodle', 'noodles', 'quinoa', 'couscous', 'bulgur', 'barley', 'millet', 'lentil', 'lentils', 'chickpea', 'chickpeas', 'oatmeal', 'porridge'])

const plainWords = (s: string) =>
  s
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z]+/)
    .filter(Boolean)

/**
 * Find catalogue candidates for one AI guess: the name first, then its search terms. A result
 * must share a real word with what the model saw; the fuzzy search alone would otherwise offer
 * tomato purée for "pizza" when the catalogue has no pizza. A colour or a cooking word is not
 * enough ("white" would offer white grapefruit juice for white rice). A staple on a plate is
 * cooked, so its dry entry and its flour are left out unless the model says it is dry; for
 * other foods the entry in the same state (cooked or raw) as the guess comes first.
 */
export async function matchCandidate(db: Db, userId: string, c: Pick<AiCandidate, 'name' | 'searchTerms'> & { label?: string | null }): Promise<Food[]> {
  const guess = [c.name, ...c.searchTerms]
  const all = [...new Set(guess.flatMap(stems))]
  const heads = all.filter((st) => !MODIFIERS.has(st))
  const want = heads.length ? heads : all
  // the name decides the state and the staple: search terms are other names, and "raw white rice"
  // or "oatmeal" among them must not make cooked rice dry or rolled oats porridge
  const named = plainWords(c.name)
  const saysDry = DRY.test(named.join(' '))
  const saysCooked = !saysDry && COOKED.test(named.join(' '))
  const staple = !saysDry && named.some((w) => STAPLES.has(w))
  const related = (f: Food) => {
    const words = plainWords(f.name + ' ' + (f.brand ?? ''))
    if (!want.some((st) => words.some((w) => w.startsWith(st)))) return false
    // a staple needs a cooked or canned entry: "white rice, long grain, unenriched" is dry without saying so
    return !staple || COOKED.test(words.join(' ')) || READY.test(words.join(' '))
  }
  // your own foods first (#69): the 2% tvorog you saved beats a catalogue entry with a similar
  // name. They are often named in your own language, so the everyday name (label) is searched too,
  // and its best hit counts without the English head-word check.
  const own = new Map<string, Food>()
  const label = c.label?.trim()
  for (const q of [...new Set([label, ...guess].filter((x): x is string => !!x))].slice(0, 4)) {
    const r = await searchFoods(db, userId, { q, page: 1, pageSize: 6, sort: 'relevance', complete: false, mine: true, source: undefined, hasBarcode: undefined })
    const hits = q === label && label !== c.name ? r.items.slice(0, 1) : r.items.filter(related)
    for (const f of hits) own.set(f.id, f)
    if (own.size) break
  }
  const seen = new Map<string, Food>()
  for (const q of guess.slice(0, 4)) {
    const r = await searchFoods(db, userId, { q, page: 1, pageSize: 6, sort: 'relevance', complete: false, mine: false, source: undefined, hasBarcode: undefined })
    for (const f of r.items) if (!seen.has(f.id) && related(f)) seen.set(f.id, f)
    if (seen.size >= 5) break
  }
  // 0: same state as the guess, 1: unknown, 2: the opposite state. The sort keeps search order within a rank.
  const rank = (f: Food) => {
    const name = plainWords(f.name).join(' ')
    const cooked = COOKED.test(name)
    const raw = DRY.test(name)
    if (saysCooked) return cooked ? 0 : raw ? 2 : 1
    if (saysDry) return raw ? 0 : cooked ? 2 : 1
    return 1
  }
  return [...own.values(), ...[...seen.values()].filter((f) => !own.has(f.id)).sort((a, b) => rank(a) - rank(b))].slice(0, 5)
}

export async function purgeExpiredPhotos(db: Db) {
  const expired = await db
    .select({ id: aiAnalyses.id, imagePath: aiAnalyses.imagePath, result: aiAnalyses.result })
    .from(aiAnalyses)
    .where(and(isNotNull(aiAnalyses.imagePath), lt(aiAnalyses.imageExpiresAt, new Date())))
  for (const e of expired) {
    await removePhotos(e)
    await db.update(aiAnalyses).set({ imagePath: null, imageExpiresAt: null }).where(eq(aiAnalyses.id, e.id))
  }
  return expired.length
}

/** Local models on a small CPU are slow; give them at least this long. */
const LOCAL_MIN_TIMEOUT_MS = 600_000

/** Analyses still waiting for the provider, so discarding one also stops the model. */
const running = new Map<string, AbortController>()

export function timeoutFor(providerId: string) {
  return providerId === 'ollama' ? Math.max(config().AI_TIMEOUT_MS, LOCAL_MIN_TIMEOUT_MS) : config().AI_TIMEOUT_MS
}

/** Models (small local ones especially) sometimes repeat an item; keep the first of each. */
function dedupe(foods: AiCandidate[]): AiCandidate[] {
  const seen = new Set<string>()
  return foods.filter((f) => {
    const k = f.name.toLowerCase().replace(/\s+/g, ' ').trim()
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
}

/** A correction: the analysis it corrects and what the person says is different. */
export const correctionSchema = z.object({ previousId: z.uuid(), note: z.string().trim().min(1).max(MAX_NOTE) })

/**
 * Start an analysis of one meal, from one photo or several. It runs as a job: when the provider
 * answers within a few seconds the finished analysis comes back directly; a slow (local) model
 * answers later and the client polls `GET /api/v1/ai/analyses/{id}`, which shows status "pending"
 * until then.
 *
 * With `correction` the model is asked again, with its earlier answer and the person's words.
 * The photos are the ones sent along, else the kept ones of the earlier analysis, else none (the
 * model then works from its answer and the correction). The earlier analysis is discarded when
 * the new one is done, and stays as it is when the new one fails.
 */
export async function analyzeMealPhoto(db: Db, user: User, file: Buffer | Buffer[], opts: { wait?: number; onLate?: (a: Analysis) => void; correction?: z.infer<typeof correctionSchema> } = {}) {
  const provider = providerFor((await loadAiConfig(db)).cfg, user.id)
  if (!provider) throw new HttpError(503, 'ai_disabled', 'Photo analysis is not set up on this server. Add the foods manually.')
  if (provider.thirdParty && !user.settings.aiPhotoConsent)
    throw new HttpError(412, 'consent_required', 'This server sends photos to an external AI provider. Confirm in Settings before using photo analysis.')
  await purgeExpiredPhotos(db).catch(() => {})

  const files = Array.isArray(file) ? file : [file]
  if (files.length > MAX_PHOTOS) throw new HttpError(400, 'too_many_photos', `At most ${MAX_PHOTOS} photos of one meal`)
  const note = opts.correction?.note
  let previous: Analysis | null = null
  if (opts.correction) {
    previous = await getAnalysis(db, user.id, opts.correction.previousId)
    if (previous.status !== 'done' || !(previous.result as AnalysisResult | null)?.candidates) throw new HttpError(409, 'not_correctable', 'This analysis cannot be corrected')
  } else if (!files.length) throw new HttpError(400, 'invalid_upload', 'Missing field "photo"')
  const jpegs: Buffer[] = []
  for (const f of files) jpegs.push(await processMealPhoto(f, config().MAX_UPLOAD_MB * 1048576))
  if (!jpegs.length && previous) for (const p of photoPaths(previous)) await readFile(p).then((b) => jpegs.push(b), () => {})
  const before = (previous?.result as AnalysisResult | null)?.candidates ?? []
  // what is known before the model answers, and stays with the answer
  const about: AnalysisResult = { ...(jpegs.length > 1 ? { photos: jpegs.length } : {}), ...(previous && note ? { correction: note, previousId: previous.id } : {}) }
  const id = crypto.randomUUID()
  const cancel = new AbortController()
  const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(timeoutFor(provider.id))])
  const retention = user.settings.photoRetentionDays
  const imagePath = retention > 0 && jpegs.length ? path.join(photoDir(user.id), `${id}.jpg`) : null
  const stored = { imagePath, result: about }

  const { id: providerId, model } = provider
  async function insert(db: Db) {
    const [row] = await db
      .insert(aiAnalyses)
      .values({ id, userId: user.id, provider: providerId, model, status: 'pending', imagePath, imageExpiresAt: imagePath ? new Date(Date.now() + retention * 86_400_000) : null, result: Object.keys(about).length ? about : null })
      .returning()
    return row
  }

  let pending: Analysis
  try {
    if (imagePath) {
      await mkdir(photoDir(user.id), { recursive: true })
      const paths = photoPaths(stored)
      for (const [i, jpeg] of jpegs.entries()) await writeFile(paths[i], jpeg, { mode: 0o600 })
    }
    const previousId = previous?.id
    pending = previousId ? await db.transaction(async (txRaw) => {
      const tx = txRaw as unknown as Db
      // Serialize requests for the same original, including requests handled by other processes.
      const [original] = await tx.select({ status: aiAnalyses.status }).from(aiAnalyses)
        .where(and(eq(aiAnalyses.id, previousId), eq(aiAnalyses.userId, user.id))).for('update')
      if (original?.status !== 'done') throw new HttpError(409, 'not_correctable', 'This analysis cannot be corrected')
      await ensureNoCorrection(tx, user.id, previousId)
      return insert(tx)
    }) : await insert(db)
  } catch (error) {
    await removePhotos(stored).catch(() => {})
    throw error
  }

  running.set(id, cancel)
  const job = (async () => {
    let parsed
    try {
      // one photo and nothing to add is the provider's own question; anything else brings its words
      const task = jpegs.length !== 1 || note ? { kind: 'meal' as const, prompt: mealPrompt(user.locale, jpegs.length, note ? { previous: before, note } : undefined), schema: analysisJsonSchema } : undefined
      parsed = parseAnalysis(await provider.analyze(jpegs.map((j) => j.toString('base64')), signal, user.locale, task))
    } catch (e) {
      const message = e instanceof AiProviderError ? e.message : (e as Error).message
      const code = e instanceof AiProviderError ? `ai_${e.kind}` : 'ai_bad_response'
      // the code goes in front of the stored text, so a later poll can still say what happened
      const [row] = await db.update(aiAnalyses).set({ status: 'failed', error: `[${code}] ${message}`.slice(0, 500) }).where(and(eq(aiAnalyses.id, id), eq(aiAnalyses.status, 'pending'))).returning()
      const status = e instanceof AiProviderError ? AI_ERROR_STATUS[e.kind] : 502
      return { row, error: new HttpError(status, code, message + '. You can still add the foods manually.', { analysisId: id }) }
    }
    const candidates: CandidateWithMatches[] = []
    try {
      for (const c of dedupe(parsed.foods)) candidates.push({ ...c, matches: (await matchCandidate(db, user.id, c)).map((f) => matchDto(foodDto(f))) })
    } catch (e) {
      // the catalogue failed us, not the model: still a finished, failed analysis, not a stuck one
      const [row] = await db.update(aiAnalyses).set({ status: 'failed', error: 'Could not look up the foods' }).where(and(eq(aiAnalyses.id, id), eq(aiAnalyses.status, 'pending'))).returning()
      console.error('photo matching:', (e as Error).message)
      return { row, error: new HttpError(500, 'internal', 'Something went wrong', { analysisId: id }) }
    }
    const result: AnalysisResult = { ...about, isFood: parsed.isFood, uncertainties: parsed.uncertainties, candidates }
    // a user who discarded it while it was running keeps it discarded
    const [row] = await db.update(aiAnalyses).set({ status: 'done', result }).where(and(eq(aiAnalyses.id, id), eq(aiAnalyses.status, 'pending'))).returning()
    // the corrected answer takes the place of the one it corrects
    if (row && previous) await discardAnalysis(db, user.id, previous.id).catch(() => {})
    return { row: row ?? pending, error: null }
  })().finally(() => running.delete(id))

  let timer: ReturnType<typeof setTimeout> | undefined
  const settled = await Promise.race([job, new Promise<null>((r) => (timer = setTimeout(() => r(null), opts.wait ?? config().AI_INLINE_WAIT_MS)))])
  clearTimeout(timer)
  if (!settled) {
    // no "done" or "failed" push for an analysis the user cancelled
    job.then((j) => j.row && !cancel.signal.aborted && opts.onLate?.(j.row)).catch(() => {})
    return { analysis: analysisDto(pending), done: false }
  }
  if (settled.error) throw settled.error
  return { analysis: analysisDto(settled.row), done: true }
}

export function analysisDto(a: Analysis) {
  const { userId: _u, imagePath, error, ...rest } = a
  // a failed analysis stores "[ai_auth] text": the code for the app's own words, the text for logs
  const m = /^\[(ai_[a-z_]+)\] (.*)$/s.exec(error ?? '')
  return { ...rest, error: m ? m[2] : error, errorCode: m ? m[1] : null, hasPhoto: !!imagePath, photoCount: photoPaths(a).length }
}

export async function getAnalysis(db: Db, userId: string, id: string): Promise<Analysis> {
  if (!z.uuid().safeParse(id).success) throw notFound('analysis')
  const [a] = await db.select().from(aiAnalyses).where(and(eq(aiAnalyses.id, id), eq(aiAnalyses.userId, userId))).limit(1)
  if (!a) throw notFound('analysis')
  if (a.status === 'pending' && Date.now() - a.createdAt.getTime() > timeoutFor(a.provider) + 60_000) {
    const [row] = await db.update(aiAnalyses).set({ status: 'failed', error: 'The analysis was interrupted. Try the photo again.' }).where(and(eq(aiAnalyses.id, a.id), eq(aiAnalyses.status, 'pending'))).returning()
    return row ?? (await db.select().from(aiAnalyses).where(eq(aiAnalyses.id, a.id)))[0]
  }
  return a
}

async function ensureNoCorrection(db: Db, userId: string, originalId: string) {
  const active = await db.select({ id: aiAnalyses.id }).from(aiAnalyses)
    .where(and(eq(aiAnalyses.userId, userId), sql`${aiAnalyses.result}->>'previousId' = ${originalId}`, inArray(aiAnalyses.status, ['pending', 'done', 'confirmed'])))
  for (const correction of active) {
    const { status } = await getAnalysis(db, userId, correction.id)
    if (status === 'pending' || status === 'done' || status === 'confirmed')
      throw new HttpError(409, 'correction_in_progress', 'A correction for this analysis already exists')
  }
}

export const confirmSchema = z.object({
  date: z.iso.date(),
  mealSlot: z.string().min(1).max(32),
  items: z
    .array(
      z.union([
        z.object({ foodId: z.uuid(), amount: z.number().positive().max(10000), unit: z.string().min(1).max(40) }),
        // a food the catalogue does not have: the user types the nutrients
        z.object({ custom: z.object({ name: z.string().trim().min(1).max(200), nutrients: z.record(z.string(), z.number().min(0).max(100000)) }) }),
      ]),
    )
    .min(1)
    .max(20),
})

/** The user-reviewed result becomes diary entries, flagged as estimated. */
export async function confirmAnalysis(db: Db, user: User, id: string, input: z.infer<typeof confirmSchema>) {
  return db.transaction(async (tx) => {
    const db = tx as unknown as Db
    if (!z.uuid().safeParse(id).success) throw notFound('analysis')
    const [a] = await db.select().from(aiAnalyses)
      .where(and(eq(aiAnalyses.id, id), eq(aiAnalyses.userId, user.id))).for('update')
    if (!a) throw notFound('analysis')
    if (a.status !== 'done') throw new HttpError(409, 'not_confirmable', a.status === 'confirmed' ? 'This analysis was already saved' : 'This analysis cannot be saved')
    await ensureNoCorrection(db, user.id, id)
    const entries = []
    for (const item of input.items) {
      const e =
        'foodId' in item
          ? await addEntry(db, user, { date: input.date, mealSlot: input.mealSlot, foodId: item.foodId, amount: item.amount, unit: item.unit, sourceKind: 'ai_photo', estimated: true, aiAnalysisId: a.id })
          : await addEntry(db, user, { date: input.date, mealSlot: input.mealSlot, custom: item.custom, amount: 1, unit: 'serving', sourceKind: 'ai_photo', estimated: true, aiAnalysisId: a.id })
      entries.push(entryDto(e))
    }
    await db.update(aiAnalyses).set({ status: 'confirmed', confirmedAt: new Date() }).where(eq(aiAnalyses.id, a.id))
    return entries
  })
}

export async function discardAnalysis(db: Db, userId: string, id: string) {
  const a = await getAnalysis(db, userId, id)
  running.get(a.id)?.abort()
  await removePhotos(a)
  await db.update(aiAnalyses).set({ status: a.status === 'confirmed' ? 'confirmed' : 'discarded', imagePath: null, imageExpiresAt: null }).where(eq(aiAnalyses.id, a.id))
}
