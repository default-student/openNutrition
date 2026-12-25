'use client'
// "2 eggs, a banana and 200 g skyr": type it or say it, check what we found, log it all at once.
// With an AI provider set up, the model reads the words (any wording, amounts guessed where none
// are given) and the catalogue supplies the nutrients; a food the catalogue does not have is
// logged with the model's own estimate. Without one it is plain search: instant, on any server.
import { uuid } from '@/lib/client/uuid'
import { useRouter } from 'next/navigation'
import { useState, useSyncExternalStore } from 'react'
import { useApp } from './AppProvider'
import Icon from './Icon'
import { MealReview, basisOf, energyOf, nutrientsOf, readyItems, type ReviewItem } from './MealReview'
import { Sheet, toast, errorText } from './ui'
import { defaultAmount } from './units'
import { api, invalidate, useApi } from '@/lib/client/api'
import { localISO } from '@/lib/client/format'
import type { Food } from '@/lib/client/types'
import { speechLocale } from '@/i18n/locales'
import { aiPrompt, parsePasted } from '@/lib/aiText'
import { copyText } from '@/lib/client/clipboard'

/** What the server found for one food of the description. */
interface Found {
  line: string
  query: string
  food: Food | null
  matches?: Food[]
  amount: number | null
  unit: string
  grams?: number | null
  confidence?: ReviewItem['confidence']
  estimate?: ReviewItem['estimate']
}

type Recognition = { lang: string; interimResults: boolean; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; onend: () => void; onerror: () => void; start: () => void; stop: () => void }
const speechCtor = (): (new () => Recognition) | null => {
  if (typeof window === 'undefined') return null
  const w = window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null
}

export function DescribeSheet({ open, onClose, date, meal }: { open: boolean; onClose: () => void; date: string; meal: string }) {
  const { t } = useApp()
  return (
    <Sheet open={open} onClose={onClose} title={t('describe.title')}>
      {open && <DescribeBody onClose={onClose} date={date} meal={meal} />}
    </Sheet>
  )
}

function DescribeBody({ onClose, date, meal }: { onClose: () => void; date: string; meal: string }) {
  const { t, fmt, user } = useApp()
  const router = useRouter()
  const imperial = user.unitSystem === 'imperial'
  const [text, setText] = useState('')
  const [items, setItems] = useState<ReviewItem[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [listening, setListening] = useState<Recognition | null>(null)
  // was the list in front of the person worked out by the AI? Then every amount is a guess.
  const [byAi, setByAi] = useState(false)
  const status = useApi<{ enabled: boolean; available: boolean; consentRequired: boolean }>('/api/v1/ai/status')
  const aiOn = !!status.data?.enabled && status.data.available && !status.data.consentRequired
  const canSpeak = useSyncExternalStore(() => () => {}, () => !!speechCtor(), () => false)

  function listen() {
    if (listening) return listening.stop()
    const Ctor = speechCtor()
    if (!Ctor) return
    const r = new Ctor()
    r.lang = speechLocale(user.locale)
    r.interimResults = false
    r.onresult = (e) => setText((s) => [s, e.results[0][0].transcript].filter(Boolean).join(', '))
    r.onend = () => setListening(null)
    r.onerror = () => setListening(null)
    setListening(r)
    r.start()
  }

  async function find() {
    // an answer pasted from the person's own AI chat: its numbers as they are, no search, no AI here
    const pasted = parsePasted(text)
    if (pasted) {
      setByAi(false)
      setItems(pasted.map((p) => ({ key: uuid(), label: p.name, query: p.name, matches: [], food: null, amount: null, unit: 'g', grams: p.grams, pasted: true, estimate: { name: p.name, grams: p.grams, nutrients: p.nutrients } })))
      return
    }
    setBusy(true)
    try {
      const r = await api<{ items: Found[]; ai?: boolean; aiError?: string | null }>('/api/v1/foods/describe', { body: { text, ai: aiOn } })
      setByAi(!!r.ai)
      if (aiOn && !r.ai) toast(t('describe.aiFailed'), true)
      setItems(
        r.items.map((i): ReviewItem => {
          const base = { key: uuid(), label: i.line, query: i.query, confidence: i.confidence, matches: i.matches ?? (i.food ? [i.food] : []), grams: i.grams, estimate: i.estimate, food: i.food }
          // no amount in the words: the food's usual portion
          return i.food && i.amount === null ? { ...base, ...defaultAmount(basisOf(i.food), imperial) } : { ...base, amount: i.amount, unit: i.unit }
        }),
      )
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }

  const chosen = readyItems(items ?? [])
  const kcal = energyOf(items ?? [])

  async function logAll() {
    setBusy(true)
    try {
      for (const i of chosen) {
        if (i.food) await api('/api/v1/diary/entries', { hint: { name: i.food.name, nutrients: nutrientsOf(i) }, body: { date, mealSlot: meal, foodId: i.food.id, amount: i.amount, unit: i.unit, sourceKind: 'search', estimated: byAi } })
        // not in the catalogue: the AI's numbers for the whole portion, as one estimated entry
        else await api('/api/v1/diary/entries', { hint: { name: i.estimate!.name, nutrients: i.estimate!.nutrients }, body: { date, mealSlot: meal, custom: { name: i.estimate!.name, nutrients: i.estimate!.nutrients }, amount: 1, unit: 'serving', sourceKind: 'custom', estimated: true } })
      }
      invalidate('/api/v1/diary/', '/api/v1/foods/recent', '/api/v1/foods/frequent', '/api/v1/analytics/')
      toast(t('add.multiLogged', { n: chosen.length }))
      onClose()
      router.push(date === localISO() ? '/' : `/?date=${date}`)
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setBusy(false)
    }
  }
  async function copyPrompt() {
    let language = 'English'
    try {
      language = new Intl.DisplayNames(['en'], { type: 'language' }).of(user.locale) ?? language
    } catch {}
    const ok = await copyText(aiPrompt(language))
    toast(ok ? t('describe.promptCopied') : t('common.copyFailed'), !ok)
  }

  return (
    <>
      <div className="relative">
        <textarea className="field on2 desc-in" autoFocus value={text} onChange={(e) => setText(e.target.value)} placeholder={t('describe.placeholder')} aria-label={t('describe.title')} />
      </div>
      <div className="flex gap-2 mt-2">
        {canSpeak && (
          <button className={'btn tinted !w-auto px-4' + (listening ? ' mic-on' : '')} onClick={listen} aria-label={t('describe.speak')} aria-pressed={!!listening}>
            <Icon name="mic" />
          </button>
        )}
        <button className="btn tinted" disabled={busy || text.trim().length < 2} onClick={() => void find()}>{busy && !items ? t(aiOn ? 'describe.thinking' : 'common.loading') : t(aiOn ? 'describe.findAi' : 'describe.find')}</button>
      </div>
      <p className="small muted mt-2">{t(aiOn ? 'describe.hintAi' : 'describe.hint')}</p>
      {!items && (
        <div className="flex items-center gap-2 mt-2">
          <span className="small muted flex-1">{t('describe.pasteHint')}</span>
          <button type="button" className="btn tinted xs !w-auto shrink-0" onClick={() => void copyPrompt()}><Icon name="copy" /> {t('describe.copyPrompt')}</button>
        </div>
      )}

      {items && (
        <div className="mt-3">
          <MealReview items={items} onChange={(update) => setItems((s) => (s ? update(s) : s))} ai={byAi} />
        </div>
      )}
      {items && (
        <div className="sheet-foot">
          <button className="btn primary" disabled={busy || !chosen.length} onClick={() => void logAll()}>
            {t('add.multiLog', { n: chosen.length, kcal: `${fmt.energyNum(kcal)} ${fmt.energyUnit}` })}
          </button>
        </div>
      )}
    </>
  )
}
