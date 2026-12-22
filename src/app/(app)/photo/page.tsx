'use client'
// Meal photo -> AI suggestions -> the user corrects foods and amounts -> diary.
// Nothing is saved without the explicit "Save" below. Nutrients come from the catalogue.
import { uuid } from '@/lib/client/uuid'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { useApp } from '@/components/AppProvider'
import { defaultMeal } from '@/components/AddSheet'
import { FoodPicker } from '@/components/FoodPicker'
import Icon from '@/components/Icon'
import { DatePill, ErrorBox, Header, NumberInput, Skeleton, toast, errorText } from '@/components/ui'
import { api, ApiError, invalidate, useApi } from '@/lib/client/api'
import { localISO, relDay } from '@/lib/client/format'
import { callNative, hasPlugin } from '@/lib/client/native'
import { nutrientsFor } from '@/lib/nutrients/calc'
import type { Food } from '@/lib/client/types'
import type { MessageKey } from '@/i18n'

interface Match {
  id: string
  name: string
  brand: string | null
  source: string
  basisUnit: 'g' | 'ml' | 'serving'
  nutrients: Food['nutrients']
  servings: Food['servings']
  defaultServingId: string | null
}
interface Candidate {
  name: string
  label?: string | null
  estimatedGrams: number | null
  portionDescription: string | null
  confidence: 'low' | 'medium' | 'high'
  notes: string | null
  matches: Match[]
}
interface Analysis {
  id: string
  provider: string
  model: string
  status: 'pending' | 'done' | 'failed' | 'confirmed' | 'discarded'
  error: string | null
  errorCode?: string | null
  createdAt: string
  hasPhoto: boolean
  result: { isFood: boolean; uncertainties: string[]; candidates: Candidate[] } | null
}
interface AiStatus {
  enabled: boolean
  available: boolean
  provider: string
  model: string | null
  thirdParty: boolean
  consentRequired: boolean
  canConfigure?: boolean
  photoRetentionDays?: number
}
interface Item {
  key: string
  label: string
  confidence?: Candidate['confidence']
  portion?: string | null
  matches: Match[]
  match: Match | null
  amount: number | null
}

/** Shrink big phone photos before upload; the server validates and re-encodes anyway. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bmp = await createImageBitmap(file)
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height))
    const c = document.createElement('canvas')
    c.width = Math.round(bmp.width * scale)
    c.height = Math.round(bmp.height * scale)
    c.getContext('2d')!.drawImage(bmp, 0, 0, c.width, c.height)
    return await new Promise<Blob>((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('encode'))), 'image/jpeg', 0.85))
  } catch {
    return file
  }
}

function unitFor(m: Match) {
  return m.basisUnit === 'serving' ? 'serving' : m.basisUnit
}

export default function PhotoPage() {
  const { t, fmt, user } = useApp()
  const router = useRouter()
  const params = useSearchParams()
  const [date, setDate] = useState(params.get('date') ?? localISO())
  const [meal, setMeal] = useState(params.get('meal') ?? defaultMeal(user.settings.mealSlots))
  const status = useApi<AiStatus>('/api/v1/ai/status')
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [items, setItems] = useState<Item[]>([])
  const [picker, setPicker] = useState<{ key: string | null; query: string } | null>(null)
  const [saving, setSaving] = useState(false)

  // a slow (local) model answers later: the page polls, and ?a= brings you back to it
  const [pending, setPending] = useState<Analysis | null>(null)
  const [resume, setResume] = useState(() => params.get('a'))
  const [now, setNow] = useState(0)

  function apply(a: Analysis) {
    setPending(null)
    if (a.status === 'failed') {
      setError(new ApiError(502, a.errorCode ?? 'ai_failed', (a.error ?? '') + (a.error?.endsWith('.') ? '' : '.')))
      return
    }
    if (a.status !== 'done' || !a.result) return
    setAnalysis(a)
    setItems(
      a.result.candidates.map((c, i) => {
        const match = c.matches[0] ?? null
        return { key: String(i), label: c.label || c.name, confidence: c.confidence, portion: c.portionDescription, matches: c.matches, match, amount: match?.basisUnit === 'serving' ? 1 : (c.estimatedGrams ?? 100) }
      }),
    )
  }
  function remember(id: string | null) {
    const u = new URL(window.location.href)
    if (id) u.searchParams.set('a', id)
    else u.searchParams.delete('a')
    window.history.replaceState(window.history.state, '', u)
  }

  useEffect(() => {
    if (!resume) return
    let gone = false
    api<{ analysis: Analysis }>(`/api/v1/ai/analyses/${resume}`)
      .then(({ analysis: a }) => {
        if (gone) return
        if (a.hasPhoto) setPreview(`/api/v1/ai/analyses/${a.id}/photo`)
        if (a.status === 'pending') setPending(a)
        else if (a.status === 'done' || a.status === 'failed') apply(a)
        else remember(null)
      })
      .catch(() => remember(null))
      .finally(() => {
        if (!gone) setResume(null)
      })
    return () => {
      gone = true
    }
  }, [resume])

  const pendingId = pending?.id
  useEffect(() => {
    if (!pendingId) return
    const tick = setInterval(() => setNow(Date.now()), 1000)
    const poll = setInterval(async () => {
      try {
        const { analysis: a } = await api<{ analysis: Analysis }>(`/api/v1/ai/analyses/${pendingId}`)
        if (a.status !== 'pending') apply(a)
      } catch {
        // offline for a moment: keep waiting
      }
    }, 2500)
    return () => {
      clearInterval(tick)
      clearInterval(poll)
    }
  }, [pendingId])

  async function onFile(file: File | undefined) {
    if (!file) return
    setError(null)
    setAnalysis(null)
    setPreview(URL.createObjectURL(file))
    setBusy(true)
    try {
      const form = new FormData()
      form.append('photo', await shrink(file), 'meal.jpg')
      const r = await api<{ analysis: Analysis }>('/api/v1/ai/analyze', { form })
      if (r.analysis.status === 'pending') {
        remember(r.analysis.id)
        setPending(r.analysis)
      } else apply(r.analysis)
    } catch (e) {
      setError(e as ApiError)
    } finally {
      setBusy(false)
    }
  }

  // A photo shared to the Android app from the gallery (OnSharePlugin): the app opens this page
  // with ?shared=1 and hands the picture over once, as if it had been chosen here.
  const shared = params.get('shared') === '1'
  useEffect(() => {
    if (!shared || !hasPlugin('OnShare')) return
    const u = new URL(window.location.href)
    u.searchParams.delete('shared')
    window.history.replaceState(window.history.state, '', u)
    callNative<{ data?: string; mime?: string }>('OnShare', 'take')
      .then((r) => {
        if (!r.data) return
        const bytes = Uint8Array.from(atob(r.data), (c) => c.charCodeAt(0))
        void onFile(new File([bytes], 'shared.jpg', { type: r.mime ?? 'image/jpeg' }))
      })
      .catch(() => toast(t('photo.sharedFailed'), true))
    // once, when the page opens: onFile and t are the ones of that first render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared])

  async function cancel() {
    if (pending) await api(`/api/v1/ai/analyses/${pending.id}`, { method: 'DELETE' }).catch(() => {})
    remember(null)
    setPending(null)
    setPreview(null)
  }

  const working = busy || !!pending || !!resume
  const waited = pending && now ? Math.max(0, Math.round((now - new Date(pending.createdAt).getTime()) / 1000)) : 0

  const kcal = (it: Item) => {
    if (!it.match || !it.amount) return null
    try {
      return nutrientsFor({ basisUnit: it.match.basisUnit, nutrients: it.match.nutrients, servings: it.match.servings, defaultServingId: it.match.defaultServingId }, { amount: it.amount, unit: unitFor(it.match) }).nutrients.energy ?? null
    } catch {
      return null
    }
  }
  const ready = items.filter((i) => i.match && i.amount)
  const total = ready.reduce((a, i) => a + (kcal(i) ?? 0), 0)

  async function save() {
    if (!analysis) return
    setSaving(true)
    try {
      await api(`/api/v1/ai/analyses/${analysis.id}/confirm`, { body: { date, mealSlot: meal, items: ready.map((i) => ({ foodId: i.match!.id, amount: i.amount!, unit: unitFor(i.match!) })) } })
      invalidate('/api/v1/diary/', '/api/v1/analytics/', '/api/v1/foods/recent', '/api/v1/foods/frequent')
      toast(t('common.saved'))
      remember(null)
      router.push(date === localISO() ? '/' : `/?date=${date}`)
    } catch (e) {
      toast(errorText(e, t), true)
    } finally {
      setSaving(false)
    }
  }

  async function discard() {
    if (analysis) await api(`/api/v1/ai/analyses/${analysis.id}`, { method: 'DELETE' }).catch(() => {})
    remember(null)
    setAnalysis(null)
    setItems([])
    setPreview(null)
  }

  const s = status.data
  const manualHref = `/add?date=${date}&meal=${meal}`

  return (
    <>
      <Header title={t('photo.title')} back={{ label: t('common.back'), to: '/' }} />
      {status.loading && <Skeleton h={120} />}
      {status.error && <ErrorBox error={status.error} onRetry={status.reload} t={t} stale={!!status.data} />}
      {s && !s.enabled && (
        <div className="card">
          <p className="font-semibold mb-1">{t('photo.disabled')}</p>
          <p className="small muted mb-3">{s.canConfigure ? t('photo.setupHint') : t('photo.disabledHint')}</p>
          <div className="grid gap-2">
            {s.canConfigure && <Link className="btn primary" href="/settings/photos#setup"><Icon name="sparkles" /> {t('photo.setup')}</Link>}
            <Link className="btn tinted" href={manualHref}><Icon name="magnifier" /> {t('photo.fallback')}</Link>
          </div>
        </div>
      )}
      {s?.enabled && !analysis && (
        <>
          <p className="muted mb-3 text-[0.9375rem]">{t('photo.intro')}</p>
          <div className="banner info">
            <Icon name="shield" />
            <div>
              {s.thirdParty ? t('photo.thirdParty', { provider: s.provider, model: s.model ?? '' }) : t('photo.local', { provider: s.provider, model: s.model ?? '' })}
              <div className="small muted mt-1">{s.photoRetentionDays ? t('photo.retention.days', { n: s.photoRetentionDays }) : t('photo.retention.none')}</div>
            </div>
          </div>
          {!s.available && <div className="banner"><Icon name="warning" /><span>{t('photo.unavailable')}</span></div>}
          {s.consentRequired ? (
            <div className="card">
              <p className="mb-3">{t('photo.consentNeeded')}</p>
              <Link className="btn tinted" href="/settings/photos">{t('tab.settings')}</Link>
            </div>
          ) : working ? null : (
            <div className="grid gap-2 mb-3">
              <label className="btn primary">
                <Icon name="camera" /> {t('photo.take')}
                <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} disabled={busy || !!pending} />
              </label>
              <label className="btn">
                <Icon name="image" /> {t('photo.choose')}
                <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif" className="sr-only" onChange={(e) => onFile(e.target.files?.[0])} disabled={busy || !!pending} data-testid="photo-input" />
              </label>
            </div>
          )}
          {!preview && !working && (
            <section className="sect-b mb-3" aria-label={t('photo.tipsTitle')}>
              {(
                [
                  ['arrowsCycle', 'photo.tip.above'],
                  ['image', 'photo.tip.plate'],
                  ['sun', 'photo.tip.light'],
                  ['list', 'photo.tip.apart'],
                ] as const
              ).map(([icon, key]) => (
                <div key={key} className="lrow !min-h-0 !py-2.5">
                  <span className="lrow-i !w-7 !h-7" style={{ '--tint': 'var(--purple)' } as React.CSSProperties}><Icon name={icon} /></span>
                  <span className="lrow-s !text-[0.875rem] !text-[var(--label)]">{t(key)}</span>
                </div>
              ))}
            </section>
          )}
          {preview && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview} alt="" className={'w-full rounded-[var(--r-card)] mb-3 object-cover ' + (working ? 'max-h-48' : 'max-h-72')} />
          )}
          {working && (
            <div className="card" aria-live="polite">
              <div className="flex items-center gap-3">
                <span className="skeleton w-6 h-6 rounded-full shrink-0" />
                <span className="flex-1">{t('photo.analyzing')}</span>
                {waited > 0 && <span className="num muted small">{Math.floor(waited / 60)}:{String(waited % 60).padStart(2, '0')}</span>}
              </div>
              {pending && (
                <>
                  <p className="small muted mt-2">{pending.provider === 'ollama' ? t('photo.slowLocal') : t('photo.slow')}</p>
                  <button className="btn plain sm mt-2 !px-0" onClick={cancel}>{t('common.cancel')}</button>
                </>
              )}
            </div>
          )}
          {error && (
            <div className="banner bad" role="alert">
              <Icon name="warning" />
              <div>
                {errorText(error, t)}
                <div className="mt-1"><Link className="text-acc-ink hit" href={manualHref}>{t('photo.fallback')}</Link></div>
              </div>
            </div>
          )}
        </>
      )}

      {analysis && (
        <>
          {preview && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={preview} alt="" className="w-full rounded-[var(--r-card)] mb-3 max-h-56 object-cover" />
          )}
          <div className="banner" role="note"><Icon name="info" /><span>{t('photo.estimateWarning')}</span></div>
          {!analysis.result?.isFood && <div className="card"><p className="mb-3">{t('photo.notFood')}</p><Link className="btn tinted" href={manualHref}>{t('photo.fallback')}</Link></div>}

          {items.map((it) => (
            <section key={it.key} className="card" aria-label={it.label}>
              <div className="flex items-start gap-2 mb-2">
                <div className="flex-1 min-w-0">
                  <div className="font-semibold capitalize">{it.label}</div>
                  {it.portion && <div className="small muted">{it.portion}</div>}
                </div>
                {it.confidence && <span className={'tag ' + (it.confidence === 'low' ? 'warn' : it.confidence === 'high' ? 'acc' : 'info')}>{t(`photo.confidence.${it.confidence}` as MessageKey)}</span>}
                <button className="iconbtn" onClick={() => setItems((s) => s.filter((x) => x.key !== it.key))} aria-label={t('photo.remove')}><Icon name="xmark" /></button>
              </div>
              <div className="lbl">{t('photo.pickMatch')}</div>
              {it.matches.length === 0 && !it.match && <p className="small miss mb-2">{t('photo.noMatch')}</p>}
              <div className="grid gap-1.5 mb-2" role="radiogroup">
                {(it.match && !it.matches.some((m) => m.id === it.match!.id) ? [it.match, ...it.matches] : it.matches).slice(0, 4).map((m) => (
                  <button key={m.id} role="radio" aria-checked={it.match?.id === m.id} className={'chip text-start !rounded-[10px] ' + (it.match?.id === m.id ? 'on' : '!bg-surface-2')} onClick={() => setItems((s) => s.map((x) => (x.key === it.key ? { ...x, match: m, amount: m.basisUnit === 'serving' ? 1 : x.amount } : x)))}>
                    {m.name} <span className="opacity-70">· {t(`source.${m.source}` as MessageKey)}</span>
                  </button>
                ))}
                <button className="btn plain xs !justify-start !px-1" onClick={() => setPicker({ key: it.key, query: it.label })}><Icon name="magnifier" /> {t('photo.searchOther')}</button>
              </div>
              {it.match && (
                <div className="flex items-center gap-2">
                  <NumberInput className="field on2 !py-2" value={it.amount} onChange={(v) => setItems((s) => s.map((x) => (x.key === it.key ? { ...x, amount: v } : x)))} ariaLabel={t('photo.grams')} />
                  <span className="small muted whitespace-nowrap">{it.match.basisUnit === 'serving' ? t('common.servings') : it.match.basisUnit === 'ml' ? 'ml' : t('photo.grams')}</span>
                  <span className="num ms-auto whitespace-nowrap">{kcal(it) !== null ? fmt.energy(kcal(it)!) : '?'}</span>
                </div>
              )}
            </section>
          ))}
          <button className="btn plain mb-3" onClick={() => setPicker({ key: null, query: '' })}><Icon name="plusCircle" /> {t('photo.addItem')}</button>

          {(analysis.result?.uncertainties.length ?? 0) > 0 && (
            <div className="card">
              <h2>{t('photo.uncertainties')}</h2>
              <ul className="list-disc ps-5 text-[0.9375rem] grid gap-1">{analysis.result?.uncertainties.map((u, i) => <li key={i}>{u}</li>)}</ul>
            </div>
          )}

          <div className="card">
            <div className="form-grid mb-3">
              <div>
                <label className="lbl" htmlFor="p-meal">{t('food.meal')}</label>
                <select id="p-meal" className="field on2" value={meal} onChange={(e) => setMeal(e.target.value)}>{user.settings.mealSlots.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select>
              </div>
              <div>
                <label className="lbl" htmlFor="p-date">{t('food.date')}</label>
                <span className="date-field"><DatePill value={date} onChange={setDate} label={t('food.date')} max={localISO()} format={(d) => relDay(d, t, fmt.date)} /></span>
              </div>
            </div>
            <div className="flex justify-between mb-3"><span className="muted">{t('nutrient.energy')} · {t('food.estimated')}</span><span className="num font-semibold">{fmt.energy(total)}</span></div>
            <button className="btn primary mb-2" onClick={save} disabled={saving || ready.length === 0}>{t('photo.saveAll', { n: ready.length })}</button>
            <button className="btn" onClick={discard}>{t('photo.discard')}</button>
          </div>
        </>
      )}

      <FoodPicker
        open={!!picker}
        initialQuery={picker?.query}
        onClose={() => setPicker(null)}
        onPick={(f) => {
          const m: Match = { id: f.id, name: f.name, brand: f.brand, source: f.source, basisUnit: f.basisUnit, nutrients: f.nutrients, servings: f.servings, defaultServingId: f.defaultServingId }
          setItems((s) =>
            picker?.key
              ? s.map((x) => (x.key === picker.key ? { ...x, match: m, amount: m.basisUnit === 'serving' ? 1 : x.amount } : x))
              : [...s, { key: uuid(), label: f.name, matches: [], match: m, amount: m.basisUnit === 'serving' ? 1 : 100 }],
          )
          setPicker(null)
        }}
      />
    </>
  )
}
