import { z } from 'zod'
import { describeWithAi } from '@/modules/ai/describe'
import { matchLine, splitMeal } from '@/modules/foods/match'
import { withUser } from '@/server/api'
import { body, HttpError, json, limit, route } from '@/server/http'
import { LIMITS } from '@/server/ratelimit'

/**
 * "2 eggs, a banana and 200 g skyr" -> foods with amounts, for the person to confirm. Nothing saved.
 * With `ai` the AI provider reads the words (any wording, amounts guessed where none are given);
 * when it cannot answer, the plain search below does what it can and `aiError` says why.
 */
export const POST = route(async (req) => {
  const { db, user } = await withUser(req)
  limit('describe', user.id, LIMITS.externalLookup)
  const { text, ai } = await body(req, z.object({ text: z.string().trim().min(2).max(1000), ai: z.boolean().default(false) }))
  let aiError: string | null = null
  if (ai) {
    try {
      return json({ items: await describeWithAi(db, user, text), ai: true })
    } catch (e) {
      if (!(e instanceof HttpError)) throw e
      aiError = e.code
    }
  }
  const items = []
  for (const line of splitMeal(text, user.locale)) items.push({ matches: [], ...(await matchLine(db, user.id, line, { plate: true, locale: user.locale, alternatives: 4 })), grams: null, confidence: null, estimate: null })
  return json({ items, ai: false, aiError })
})
