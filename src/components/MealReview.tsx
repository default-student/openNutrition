'use client'
// What a meal was, for the person to check before anything is logged. One view for every way in:
// a photo, a description in words, an answer pasted from an AI chat. Each food shows what the
// catalogue offers for it (choose another, or search), the amount in a unit that food knows, and,
// where the AI gave its own numbers, that estimate as one more choice.
import { uuid } from '@/lib/client/uuid'
import { useState } from 'react'
import { useApp } from './AppProvider'
import { FoodPicker } from './FoodPicker'
import Icon from './Icon'
import { NumberInput } from './ui'
import { convertAmount, defaultAmount, unitOptions } from './units'
import { foodName } from '@/lib/client/foodName'
import { nutrientsFor, type NutritionBasis } from '@/lib/nutrients/calc'
import type { Food } from '@/lib/client/types'
import type { MessageKey } from '@/i18n'

/** What a catalogue food needs here. A stored photo analysis carries less than the search does. */
export type ReviewFood = Pick<Food, 'id' | 'name' | 'brand' | 'source' | 'basisUnit' | 'nutrients' | 'servings' | 'defaultServingId'> & Partial<Pick<Food, 'density' | 'packageQuantity' | 'packageUnit' | 'nutrientFlags' | 'names'>>

export interface ReviewItem {
  key: string
  /** what the person or the AI called it */
  label: string
  /** a second line: "half a plate", "from your paste" */
  sub?: string | null
  /** what to search the catalogue for; the label when missing */
  query?: string
  confidence?: 'low' | 'medium' | 'high' | null
  matches: ReviewFood[]
  /** the catalogue food chosen; null logs the estimate, if there is one */
  food: ReviewFood | null
  amount: number | null
  unit: string
  /** the weight the AI worked out, used again when another food is chosen */
  grams?: number | null
  /** the AI's own numbers for the whole amount */
  estimate?: { name: string; grams: number | null; nutrients: Record<string, number> } | null
  /** the estimate comes from an answer the person pasted */
  pasted?: boolean
}

export function basisOf(f: ReviewFood): NutritionBasis {
  return {
    basisUnit: f.basisUnit,
    nutrients: f.nutrients,
    flags: f.nutrientFlags,
    density: f.density,
    servings: f.servings,
    defaultServingId: f.defaultServingId,
    packageQuantity: f.packageQuantity && f.packageUnit ? { quantity: f.packageQuantity, unit: f.packageUnit } : null,
  }
}

/**
 * The amount a food starts with: the one already there when it is a weight or volume this food
 * understands, else the AI's weight, else the food's usual portion.
 */
export function portionOf(f: ReviewFood, prev: { amount?: number | null; unit?: string; grams?: number | null }, imperial: boolean): { amount: number; unit: string } {
  const b = basisOf(f)
  const fits = (amount: number, unit: string) => {
    try {
      nutrientsFor(b, { amount, unit })
      return true
    } catch {
      return false
    }
  }
  // a serving belongs to the food it came from: only weights and volumes carry over
  if (prev.amount && prev.unit && !prev.unit.startsWith('serving') && prev.unit !== 'package' && fits(prev.amount, prev.unit)) return { amount: prev.amount, unit: prev.unit }
  if (prev.grams) for (const u of f.basisUnit === 'ml' ? ['ml', 'g'] : ['g', 'ml']) if (fits(prev.grams, u)) return { amount: Math.round(prev.grams), unit: u }
  return defaultAmount(b, imperial)
}

/** The nutrients an item would log, or undefined while it cannot be worked out. */
export function nutrientsOf(it: ReviewItem): Record<string, number | undefined> | undefined {
  if (!it.food) return it.estimate?.nutrients
  if (!it.amount) return undefined
  try {
    return nutrientsFor(basisOf(it.food), { amount: it.amount, unit: it.unit }).nutrients
  } catch {
    return undefined
  }
}

/** The items that can be logged as they stand. */
export const readyItems = (items: ReviewItem[]) => items.filter((i) => (i.food ? !!i.amount && !!nutrientsOf(i) : !!i.estimate))
export const energyOf = (items: ReviewItem[]) => readyItems(items).reduce((a, i) => a + (nutrientsOf(i)?.energy ?? 0), 0)

export function MealReview({ items, onChange, ai = false }: { items: ReviewItem[]; onChange: (update: (items: ReviewItem[]) => ReviewItem[]) => void; ai?: boolean }) {
  const { t, fmt, user } = useApp()
  const imperial = user.unitSystem === 'imperial'
  const [picker, setPicker] = useState<{ key: string | null; query: string } | null>(null)
  const patch = (key: string, change: (x: ReviewItem) => ReviewItem) => onChange((s) => s.map((x) => (x.key === key ? change(x) : x)))
  const choose = (x: ReviewItem, f: ReviewFood): ReviewItem => ({ ...x, food: f, matches: x.matches.some((m) => m.id === f.id) ? x.matches : [f, ...x.matches], ...portionOf(f, x, imperial) })

  return (
    <>
      {items.map((it) => {
        const at = it.food ? it.matches.findIndex((m) => m.id === it.food!.id) : -1
        // four choices at most, the chosen one always among them
        const shown = at >= 4 ? [it.food!, ...it.matches.slice(0, 3)] : it.matches.slice(0, 4)
        const basis = it.food ? basisOf(it.food) : null
        const units = basis ? unitOptions(basis, t, imperial) : []
        if (basis && !units.some((u) => u.value === it.unit)) units.unshift({ value: it.unit, label: it.unit.startsWith('serving') ? t('common.serving') : it.unit })
        const energy = nutrientsOf(it)?.energy
        return (
          <section key={it.key} className="card" aria-label={it.label}>
            <div className="flex items-start gap-2 mb-2">
              <div className="flex-1 min-w-0">
                <div className="font-semibold first-letter:uppercase">{it.label}</div>
                {it.sub && <div className="small muted">{it.sub}</div>}
              </div>
              {it.confidence && <span className={'tag ' + (it.confidence === 'low' ? 'warn' : it.confidence === 'high' ? 'acc' : 'info')}>{t(`photo.confidence.${it.confidence}` as MessageKey)}</span>}
              <button className="iconbtn" onClick={() => onChange((s) => s.filter((x) => x.key !== it.key))} aria-label={t('photo.remove')}><Icon name="xmark" /></button>
            </div>
            <div className="lbl">{t('photo.pickMatch')}</div>
            {shown.length === 0 && !it.estimate && <p className="small miss mb-2">{t('photo.noMatch')}</p>}
            <div className="grid gap-1.5 mb-2" role="radiogroup" aria-label={t('photo.pickMatch')}>
              {shown.map((m) => (
                <button key={m.id} role="radio" aria-checked={it.food?.id === m.id} className={'chip text-start !rounded-[10px] ' + (it.food?.id === m.id ? 'on' : '!bg-surface-2')} onClick={() => patch(it.key, (x) => choose(x, m))}>
                  {foodName(m, user.locale)} <span className="opacity-70">· {m.brand ? `${m.brand} · ` : ''}{t(`source.${m.source}` as MessageKey)}</span>
                </button>
              ))}
              {it.estimate && (
                <button role="radio" aria-checked={!it.food} className={'chip text-start !rounded-[10px] ' + (!it.food ? 'on' : '!bg-surface-2')} onClick={() => patch(it.key, (x) => ({ ...x, food: null }))}>
                  {t(it.pasted ? 'describe.pasted' : 'review.aiEstimate')} <span className="opacity-70">· {fmt.energy(it.estimate.nutrients.energy ?? 0)}</span>
                </button>
              )}
              <button className="btn plain xs !justify-start !px-1" onClick={() => setPicker({ key: it.key, query: it.query ?? it.label })}><Icon name="magnifier" /> {t('photo.searchOther')}</button>
            </div>
            {it.food && basis ? (
              <div className="flex items-center gap-2">
                <NumberInput className="field on2 !py-2 !w-24" value={it.amount} onChange={(v) => patch(it.key, (x) => ({ ...x, amount: v }))} ariaLabel={t('food.amount')} />
                <select className="field on2 !py-2 flex-1 min-w-0" value={it.unit} onChange={(e) => patch(it.key, (x) => ({ ...x, unit: e.target.value, amount: convertAmount(basis, x.amount, x.unit, e.target.value, imperial) }))} aria-label={t('food.unit')}>
                  {units.map((u) => <option key={u.value} value={u.value}>{u.label}</option>)}
                </select>
                <span className="num ms-auto whitespace-nowrap">{energy !== undefined ? fmt.energy(energy) : '?'}</span>
              </div>
            ) : it.estimate ? (
              <div className="flex items-center gap-2">
                <span className="small muted flex-1">{t('food.estimated')}{it.estimate.grams ? ` · ${fmt.num(it.estimate.grams, 0)} g` : ''}</span>
                <span className="num ms-auto whitespace-nowrap">{fmt.energy(it.estimate.nutrients.energy ?? 0)}</span>
              </div>
            ) : null}
          </section>
        )
      })}
      <button className="btn plain mb-3" onClick={() => setPicker({ key: null, query: '' })}><Icon name="plusCircle" /> {t(ai ? 'photo.addItem' : 'common.add')}</button>

      <FoodPicker
        open={!!picker}
        initialQuery={picker?.query}
        onClose={() => setPicker(null)}
        onPick={(f) => {
          const key = picker?.key
          if (key) patch(key, (x) => choose(x, f))
          else onChange((s) => [...s, { key: uuid(), label: foodName(f, user.locale), matches: [f], food: f, ...defaultAmount(basisOf(f), imperial) }])
          setPicker(null)
        }}
      />
    </>
  )
}
