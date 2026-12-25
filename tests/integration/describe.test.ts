import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { call, freshDb, signUp } from '../helpers'
import { POST as describeMeal } from '@/app/api/v1/foods/describe/route'
import { PATCH as patchMe } from '@/app/api/v1/me/route'
import { splitMeal } from '@/modules/foods/match'
import { resetConfig } from '@/server/config'
import { upsertFoods } from '@/modules/foods/service'
import { POST as contribute } from '@/app/api/v1/foods/route'
import { matchCandidate } from '@/modules/ai/service'
import type { NormalizedFood } from '@/modules/sources/types'

const base = (o: Partial<NormalizedFood>): NormalizedFood => ({
  source: 'usda', sourceId: '1', name: 'X', brand: null, category: null, barcode: null, barcodeAliases: [], basisUnit: 'g',
  nutrients: {}, nutrientFlags: {}, density: null, servings: [], defaultServingId: null, packageQuantity: null, packageUnit: null,
  ingredientsText: null, imageUrl: null, imageLicense: null, license: 'CC0-1.0', attribution: 'USDA', sourceUrl: null, language: 'en',
  qualityFlags: [], sourceUpdatedAt: null, ...o,
})

let h: Awaited<ReturnType<typeof freshDb>>
let alice: Awaited<ReturnType<typeof signUp>>
beforeAll(async () => {
  h = await freshDb()
  alice = await signUp('alice')
  await upsertFoods(h.db, [
    base({ sourceId: 'e', name: 'Egg, whole, raw', nutrients: { energy: 143 }, servings: [{ id: 'p1', label: '1 large', quantity: 50, unit: 'g' }] }),
    base({ sourceId: 'b', name: 'Bananas, ripe and slightly ripe, raw', nutrients: { energy: 89 }, servings: [{ id: 'p2', label: '1 medium', quantity: 118, unit: 'g' }] }),
    base({ sourceId: 's', name: 'Yogurt, Greek, plain, nonfat', nutrients: { energy: 59 } }),
    base({ sourceId: 'r1', name: 'Rice, white, long-grain, raw', nutrients: { energy: 365 } }),
    base({ sourceId: 'r2', name: 'Rice, white, long-grain, cooked', nutrients: { energy: 130 } }),
  ])
})
afterAll(() => h.close())

describe('describe your meal', () => {
  it('splits a sentence into foods, in English and German', () => {
    expect(splitMeal('2 eggs, a banana and 200 g greek yogurt')).toEqual(['2 eggs', 'a banana', '200 g greek yogurt'])
    expect(splitMeal('zwei Eier mit Toast\n1,5 dl Milch')).toEqual(['zwei Eier', 'Toast', '1,5 dl Milch'])
    expect(splitMeal('2 œufs et une banane')).toEqual(['2 œufs', 'une banane'])
    expect(splitMeal('200 g de arroz con pollo y una manzana')).toEqual(['200 g de arroz', 'pollo', 'una manzana'])
    expect(splitMeal('2 quả trứng và 1 quả chuối')).toEqual(['2 quả trứng', '1 quả chuối'])
    // "com" splits Portuguese ("with") but is unaccented "cơm" (rice) in Vietnamese
    expect(splitMeal('frango com arroz', 'pt')).toEqual(['frango', 'arroz'])
    expect(splitMeal('thit kho com trung', 'vi')).toEqual(['thit kho com trung'])
    expect(splitMeal('cơm tấm với trứng', 'vi')).toEqual(['cơm tấm', 'trứng'])
    // Chinese: 、 and ， separate, and 和/与/跟 are conjunctions too; 和牛, 和面 and 和风 stay whole
    expect(splitMeal('两个鸡蛋、200克米饭和一片面包', 'zh-Hans')).toEqual(['两个鸡蛋', '200克米饭', '一片面包'])
    expect(splitMeal('鸡胸肉，西兰花、糙米', 'zh-Hans')).toEqual(['鸡胸肉', '西兰花', '糙米'])
    expect(splitMeal('鸡蛋和牛奶', 'zh-Hans')).toEqual(['鸡蛋', '牛奶'])
    expect(splitMeal('鸡胸肉和西兰花', 'zh-Hans')).toEqual(['鸡胸肉', '西兰花'])
    expect(splitMeal('鸡蛋 和 牛奶', 'zh-Hans')).toEqual(['鸡蛋', '牛奶'])
    expect(splitMeal('鸡蛋与牛奶', 'zh-Hans')).toEqual(['鸡蛋', '牛奶'])
    expect(splitMeal('和牛', 'zh-Hans')).toEqual(['和牛'])
    expect(splitMeal('和牛和鸡蛋', 'zh-Hans')).toEqual(['和牛', '鸡蛋'])
    // a Chinese-locale user may still type English; keep the English conjunctions
    expect(splitMeal('2 eggs and 200 g rice', 'zh-Hans')).toEqual(['2 eggs', '200 g rice'])
  })
  it('splits a meal in Traditional Chinese (Taiwan) the same way', () => {
    expect(splitMeal('兩顆蛋、一根香蕉和200克希臘優格', 'zh-Hant')).toEqual(['兩顆蛋', '一根香蕉', '200克希臘優格'])
    expect(splitMeal('雞胸肉，花椰菜。糙米飯', 'zh-Hant')).toEqual(['雞胸肉', '花椰菜', '糙米飯'])
    expect(splitMeal('雞蛋與牛奶還有吐司', 'zh-Hant')).toEqual(['雞蛋', '牛奶', '吐司'])
    // 和 before 牛奶 is a conjunction; 和牛 (wagyu) and 和麵 (dough) stay whole
    expect(splitMeal('雞胸肉和牛奶', 'zh-Hant')).toEqual(['雞胸肉', '牛奶'])
    expect(splitMeal('和牛漢堡跟薯條', 'zh-Hant')).toEqual(['和牛漢堡', '薯條'])
    expect(splitMeal('雞蛋和麵包', 'zh-Hant')).toEqual(['雞蛋', '麵包'])
    expect(splitMeal('和麵', 'zh-Hant')).toEqual(['和麵'])
    // one character is a whole food
    expect(splitMeal('蛋和飯', 'zh-Hant')).toEqual(['蛋', '飯'])
  })
  it('matches each part to a food with an amount it understands', async () => {
    const r = await call(describeMeal, 'POST', '/x', { cookie: alice.cookie, body: { text: '2 eggs, a banana and 200 g greek yogurt and a moon rock' } })
    expect(r.status).toBe(200)
    const [eggs, banana, yogurt, rock] = r.json.items
    expect(eggs).toMatchObject({ food: { name: 'Egg, whole, raw' }, amount: 2, unit: 'serving:p1' })
    expect(banana).toMatchObject({ food: { name: 'Bananas, ripe and slightly ripe, raw' }, amount: 1, unit: 'serving:p2' })
    expect(yogurt).toMatchObject({ food: { name: 'Yogurt, Greek, plain, nonfat' }, amount: 200, unit: 'g' })
    expect(rock.food).toBeNull()
    expect(rock.matches).toEqual([])
  })
  it('offers the other foods the same words find, the chosen one first', async () => {
    const r = await call(describeMeal, 'POST', '/x', { cookie: alice.cookie, body: { text: '200 g rice' } })
    expect(r.status).toBe(200)
    const [rice] = r.json.items
    // on a plate rice is cooked; the dry one is still there to choose
    expect(rice).toMatchObject({ food: { name: 'Rice, white, long-grain, cooked' }, amount: 200, unit: 'g' })
    expect(rice.matches.map((m: { name: string }) => m.name)).toEqual(['Rice, white, long-grain, cooked', 'Rice, white, long-grain, raw'])
  })
  it('your own food comes before the catalogue, found by its everyday name too (#69)', async () => {
    const bob = await signUp('bob-tvorog')
    await upsertFoods(h.db, [base({ sourceId: 'cc', name: 'Cheese, cottage, lowfat, 2% milkfat', nutrients: { energy: 81 } })])
    const mine = await call(contribute, 'POST', '/api/v1/foods', { cookie: bob.cookie, body: { name: 'Творог 2%', basisUnit: 'g', nutrients: { energy: 103, protein: 18 }, servings: [] } })
    expect(mine.status).toBe(201)
    const [first] = await matchCandidate(h.db, bob.id, { name: 'Cottage cheese, 2%', label: 'Творог 2%', searchTerms: ['cottage cheese'] })
    expect(first.id).toBe(mine.json.food.id)
    // someone else's food is not theirs: alice still gets the catalogue entry
    const [hers] = await matchCandidate(h.db, alice.id, { name: 'Cottage cheese, 2%', label: 'Творог 2%', searchTerms: ['cottage cheese'] })
    expect(hers.name).toBe('Cheese, cottage, lowfat, 2% milkfat')
  })
  it('matches a food written as one Chinese character', async () => {
    const zh = await signUp('zh-one')
    await call(patchMe, 'PATCH', '/api/v1/me', { cookie: zh.cookie, body: { locale: 'zh-Hans' } })
    const r = await call(describeMeal, 'POST', '/x', { cookie: zh.cookie, body: { text: '一个蛋' } })
    expect(r.status).toBe(200)
    expect(r.json.items[0]).toMatchObject({ food: { name: 'Egg, whole, raw' }, amount: 1 })
  })
  it('reads a meal described in Traditional Chinese, without spaces', async () => {
    const tw = await signUp('zh-hant')
    await call(patchMe, 'PATCH', '/api/v1/me', { cookie: tw.cookie, body: { locale: 'zh-Hant' } })
    const r = await call(describeMeal, 'POST', '/x', { cookie: tw.cookie, body: { text: '兩顆蛋、一根香蕉和200克希臘優格' } })
    expect(r.status).toBe(200)
    const [eggs, banana, yogurt] = r.json.items
    expect(eggs).toMatchObject({ food: { name: 'Egg, whole, raw' }, amount: 2, unit: 'serving:p1' })
    expect(banana).toMatchObject({ food: { name: 'Bananas, ripe and slightly ripe, raw' }, amount: 1, unit: 'serving:p2' })
    expect(yogurt).toMatchObject({ food: { name: 'Yogurt, Greek, plain, nonfat' }, amount: 200, unit: 'g' })
  })
  it('leaves a one-character food unplaced when only a longer English word contains its translation', async () => {
    // 梨 is pear; "pear" is also the start of "pearl", which is not a pear
    await upsertFoods(h.db, [base({ sourceId: 'pearl', name: 'Onions, pearl, raw', nutrients: { energy: 40 } })])
    const tw = await signUp('zh-pear')
    await call(patchMe, 'PATCH', '/api/v1/me', { cookie: tw.cookie, body: { locale: 'zh-Hant' } })
    const r = await call(describeMeal, 'POST', '/x', { cookie: tw.cookie, body: { text: '一顆梨' } })
    expect(r.status).toBe(200)
    expect(r.json.items[0].food).toBeNull()
  })
  it('with the AI: the model names foods and amounts, the catalogue gives the nutrients, and what it lacks keeps the model\'s estimate', async () => {
    const before = process.env.AI_PROVIDER
    process.env.AI_PROVIDER = 'mock'
    resetConfig()
    try {
      await upsertFoods(h.db, [base({ sourceId: 'o', name: 'Oats, rolled, dry', nutrients: { energy: 379 } })])
      const r = await call(describeMeal, 'POST', '/x', { cookie: alice.cookie, body: { text: 'a bowl of porridge and one of those pink smoothie bowls', ai: true } })
      expect(r.status).toBe(200)
      expect(r.json.ai).toBe(true)
      const [oats, bowl] = r.json.items
      expect(oats).toMatchObject({ line: 'Oats', food: { name: 'Oats, rolled, dry' }, amount: 60, unit: 'g', grams: 60, estimate: { nutrients: { energy: 228 } } })
      expect(oats.matches[0]).toMatchObject({ name: 'Oats, rolled, dry' })
      expect(bowl.matches).toEqual([])
      expect(bowl).toMatchObject({ line: 'Smoothie bowl', food: null, estimate: { name: 'Smoothie bowl', grams: 350, nutrients: { energy: 310, protein: 6, carbohydrate: 58, fat: 5 } } })
    } finally {
      if (before === undefined) delete process.env.AI_PROVIDER
      else process.env.AI_PROVIDER = before
      resetConfig()
    }
  })
  it('asked for the AI where none is set up: the plain search answers and says so', async () => {
    const before = process.env.AI_PROVIDER
    process.env.AI_PROVIDER = 'none'
    resetConfig()
    try {
      const r = await call(describeMeal, 'POST', '/x', { cookie: alice.cookie, body: { text: '2 eggs', ai: true } })
      expect(r.json).toMatchObject({ ai: false, aiError: 'ai_disabled' })
      expect(r.json.items[0]).toMatchObject({ food: { name: 'Egg, whole, raw' }, amount: 2, estimate: null })
    } finally {
      if (before === undefined) delete process.env.AI_PROVIDER
      else process.env.AI_PROVIDER = before
      resetConfig()
    }
  })
  it('a described plate means cooked rice, unless it says raw', async () => {
    const r = await call(describeMeal, 'POST', '/x', { cookie: alice.cookie, body: { text: '150 g rice, 80 g raw rice' } })
    expect(r.json.items[0].food.name).toBe('Rice, white, long-grain, cooked')
    expect(r.json.items[1].food.name).toBe('Rice, white, long-grain, raw')
  })
})
