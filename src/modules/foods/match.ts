// "2 eggs", "160 g rolled oats", "a banana": one line of text to a food from the catalogue with an
// amount that food understands. Shared by recipe links and "describe your meal". No AI involved:
// the same search people use, so results are as good (and as fast) as typing it in.
import type { Db } from '@/db'
import { nutrientsFor } from '@/lib/nutrients/calc'
import { parseIngredientLine } from '@/lib/import/recipe'
import { basisFromSnapshot, snapshotFromFood } from '../diary/snapshot'
import { foodDto, searchFoods, type Food, type SearchInput } from './service'
import { englishFor } from './terms'

// On a plate these are cooked; "150 g rice" in a described meal is never 150 g of dry rice.
const EATEN_COOKED = /\b(rice|reis|pasta|spaghetti|noodles?|nudeln|teigwaren|quinoa|couscous|bulgur|lentils?|linsen|beans|bohnen|potato(es)?|kartoffeln?|barley|millet)\b/i
const SAYS_RAW = /\b(raw|dry|dried|uncooked|roh|trocken|ungekocht)\b/i

/** `plate`: the line describes food as eaten (describe your meal), not a recipe ingredient. */
export async function matchLine(db: Db, userId: string, line: string, opts: { plate?: boolean; locale?: string; alternatives?: number } = {}) {
  const p = parseIngredientLine(line)
  // one Chinese character is a whole word (蛋, 饭, 茶); one Latin letter is not. The ranges are the
  // ones searchKey keeps, so a character it would fold away cannot trigger a one-character search.
  const more = Math.max(0, opts.alternatives ?? 0)
  const findAll = async (q: string) => (q.length >= 2 || /[々㐀-䶿一-鿿豈-﫿]/.test(q) ? (await searchFoods(db, userId, { q, page: 1, pageSize: 1 + more, complete: false } as SearchInput, opts.locale)).items : [])
  const cookedFirst = opts.plate && EATEN_COOKED.test(p.food) && !SAYS_RAW.test(line)
  const cooked = cookedFirst ? await findAll(`${p.food} cooked`) : []
  // the plain search is only needed when the cooked one found nothing, or for the other choices
  const plain = !cooked.length || more ? await findAll(p.food) : []
  const found = cooked[0] ?? plain[0]
  const hit = found && reliable(found, p.food) ? found : undefined
  // what else the same words find, for the person to choose from: the hit first
  const matches = more ? [...new Map([...cooked, ...plain].filter((f) => reliable(f, p.food)).map((f) => [f.id, f])).values()].slice(0, 1 + more).map(foodDto) : undefined
  let amount: number | null = null
  let unit = 'g'
  if (hit && p.amount !== null) {
    const basis = basisFromSnapshot(snapshotFromFood(hit))
    const fits = (u: string, a: number) => {
      try {
        nutrientsFor(basis, { amount: a, unit: u })
        return true
      } catch {
        return false
      }
    }
    // "3 eggs": a count means the food's own piece, if it has one that is not a generic portion
    const piece = hit.servings.find((s) => !/reference serving/i.test(s.label))
    if (p.unit && fits(p.unit, p.amount)) [amount, unit] = [p.amount, p.unit]
    else if (!p.unit && piece && fits(`serving:${piece.id}`, p.amount)) [amount, unit] = [p.amount, `serving:${piece.id}`]
    else if (!p.unit && hit.basisUnit === 'serving' && hit.servings[0]) [amount, unit] = [p.amount, `serving:${hit.servings[0].id}`]
  }
  return { line, query: p.food, food: hit ? foodDto(hit) : null, amount, unit, ...(matches ? { matches } : {}) }
}

const ONE_HAN = /^[々㐀-䶿一-鿿豈-﫿]$/
/**
 * One Chinese character is a short query whose English word is often part of a longer one: 蛋 is egg,
 * and "egg" is also in "eggplant". Such a hit counts only when its key has the character itself or the
 * English word as a whole word; anything else stays unplaced rather than logged as the wrong food.
 */
function reliable(hit: Food, query: string): boolean {
  if (!ONE_HAN.test(query) || hit.searchText.includes(query)) return true
  // compared without a plural ending on either side: the word list says "mushrooms", a key may say "mushroom"
  const one = (w: string) => w.replace(/(es|s)$/, '')
  const words = new Set(hit.searchText.replace(/,/g, ' ').split(' ').flatMap((w) => [w, one(w)]))
  const has = (w: string) => words.has(w) || words.has(one(w))
  return englishFor(query, 'zh').some((en) => en.split(' ').every(has))
}

/** "2 eggs, a banana and 200 g skyr" -> ["2 eggs", "a banana", "200 g skyr"] (and the same words in the other app languages). */
// "com" is Portuguese for "with" but also unaccented Vietnamese "cơm" (rice), so Vietnamese gets its own list
const SEPARATOR = /\n|;|,(?!\d)|\s+(?:and|und|with|mit|plus|et|avec|e|con|y|com|và|với|\+|&)\s+/i
const SEPARATOR_VI = /\n|;|,(?!\d)|\s+(?:and|with|plus|và|với|\+|&)\s+/i
// Chinese puts no spaces around a word, so the fullwidth marks carry the break. 和 / 与 / 跟 are
// conjunctions too, but 和牛 (wagyu), 和面 (dough) and 和风 (Japanese style) keep theirs; splitMeal
// protects those words before splitting and restores them. One character is a whole food ("鱼", "蛋").
const SEPARATOR_ZH = /\n|;|；|,(?!\d)|，|、|。|以及|还有|還有|外加|[和与與跟]|\s+(?:and|und|with|mit|plus|et|avec|e|con|y|com|và|với|\+|&)\s+/i
// "鸡蛋和牛奶" is two foods, not 和牛 + 奶: only protect 和牛 when 奶 does not follow.
// The same in Traditional characters: 和麵 (dough) and 和風.
const ZH_KEEP = /和牛(?!奶)|和面(?!包|粉|团|条|筋|饼|食|糊|酱)|和麵(?!包|粉|團|條|筋|餅|食|糊|醬)|和[风風]/g
const isChinese = (locale?: string) => !!locale && /^zh(-|$)/i.test(locale)
export function splitMeal(text: string, locale?: string): string[] {
  if (isChinese(locale)) {
    const keep: string[] = []
    const marked = text.replace(ZH_KEEP, (m) => `\u0000${keep.push(m) - 1}\u0000`)
    return marked
      .split(SEPARATOR_ZH)
      .map((s) => s.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]).trim())
      .filter((s) => s.length >= 1)
      .slice(0, 20)
  }
  return text
    .split(locale === 'vi' ? SEPARATOR_VI : SEPARATOR)
    .map((s) => s.trim())
    .filter((s) => s.length >= 2)
    .slice(0, 20)
}
