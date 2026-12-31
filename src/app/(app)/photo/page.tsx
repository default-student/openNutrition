'use client'
// Meal photo -> AI suggestions -> the user corrects foods and amounts -> diary.
// Nothing is saved without the explicit "Save" below. Nutrients come from the catalogue.
// A meal can be several photos at once (chosen together, or shared to the app together). Once the
// AI has answered, the person can say in words what is different and have it look again.
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useApp } from '@/components/AppProvider'
import { defaultMeal } from '@/components/AddSheet'
import Icon from '@/components/Icon'
import { DatePill, ErrorBox, Header, Skeleton, toast, errorText } from '@/components/ui'
import { MealReview, energyOf, portionOf, readyItems, type ReviewFood, type ReviewItem } from '@/components/MealReview'
import { api, ApiError, invalidate, useApi } from '@/lib/client/api'
import { localISO, relDay } from '@/lib/client/format'
import { callNative, hasPlugin } from '@/lib/client/native'

type Match = ReviewFood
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
  /** how many photos of this meal the server still has */
  photoCount?: number
  /** done: what the AI found; `correction` is what the person told it before this answer */
  result: { isFood?: boolean; uncertainties?: string[]; candidates?: Candidate[]; correction?: string; previousId?: string } | null
}
/** As on the server (MAX_PHOTOS, MAX_NOTE in src/modules/ai/schema.ts). */
const MAX_PHOTOS = 6
const MAX_NOTE = 500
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

export default function PhotoPage() {
  const { t, fmt, user } = useApp()
  const imperial = user.unitSystem === 'imperial'
  const router = useRouter()
  const params = useSearchParams()
  const [date, setDate] = useState(params.get('date') ?? localISO())
  const [meal, setMeal] = useState(params.get('meal') ?? defaultMeal(user.settings.mealSlots))
  const status = useApi<AiStatus>('/api/v1/ai/status')
  const [previews, setPreviews] = useState<string[]>([])
  // the photos as they were sent, to send again with a correction (the server may keep none)
  const sent = useRef<Blob[]>([])
  const [shareCount, setShareCount] = useState<{ used: number; total: number } | null>(null)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [analysis, setAnalysis] = useState<Analysis | null>(null)
  const [items, setItems] = useState<ReviewItem[]>([])
  const [saving, setSaving] = useState(false)

  // a slow (local) model answers later: the page polls, and ?a= brings you back to it
  const [pending, setPending] = useState<Analysis | null>(null)
  const [resume, setResume] = useState(() => params.get('a'))
  const [now, setNow] = useState(0)

  const remember = useCallback((id: string | null) => {
    const u = new URL(window.location.href)
    if (id) u.searchParams.set('a', id)
    else u.searchParams.delete('a')
    window.history.replaceState(window.history.state, '', u)
  }, [])

  const show = useCallback((a: Analysis) => {
    if (a.status !== 'done' || !a.result?.candidates) return
    if (!sent.current.length) {
      setPreviews(Array.from({ length: a.photoCount ?? Number(a.hasPhoto) }, (_, i) =>
        `/api/v1/ai/analyses/${a.id}/photo?i=${i}`))
    }
    setAnalysis(a)
    setNote('')
    setItems(
      a.result.candidates.map((c, i): ReviewItem => {
        const food = c.matches[0] ?? null
        const base = { key: String(i), label: c.label || c.name, query: c.name, sub: c.portionDescription, confidence: c.confidence, matches: c.matches, grams: c.estimatedGrams, food }
        return food ? { ...base, ...portionOf(food, { grams: c.estimatedGrams }, imperial) } : { ...base, amount: c.estimatedGrams ? Math.round(c.estimatedGrams) : null, unit: 'g' }
      }),
    )
  }, [imperial])

  const apply = useCallback((a: Analysis) => {
    setPending(null)
    if (a.status === 'done') {
      show(a)
      remember(a.id)
    } else {
      remember(a.result?.previousId ?? null)
      if (a.status === 'failed') {
        setError(new ApiError(502, a.errorCode ?? 'ai_failed', a.error ?? ''))
        setNote(a.result?.correction ?? '')
      }
    }
  }, [remember, show])

  useEffect(() => {
    if (!resume) return
    let gone = false
    async function reopen() {
      const { analysis: a } = await api<{ analysis: Analysis }>(`/api/v1/ai/analyses/${resume}`)
      const previousId = a.result?.previousId
      if (a.status !== 'done' && previousId) {
        const original = await api<{ analysis: Analysis }>(`/api/v1/ai/analyses/${previousId}`).catch(() => null)
        if (!gone && original) show(original.analysis)
      }
      if (gone) return
      if (a.status === 'pending') {
        setNote(a.result?.correction ?? '')
        setPending(a)
      } else apply(a)
    }
    void reopen()
      .catch(() => { if (!gone) remember(null) })
      .finally(() => { if (!gone) setResume(null) })
    return () => { gone = true }
  }, [resume, apply, remember, show])

  const pendingId = pending?.id
  useEffect(() => {
    if (!pendingId) return
    let gone = false
    let poll: ReturnType<typeof setTimeout>
    const tick = setInterval(() => setNow(Date.now()), 1000)
    async function check() {
      try {
        const { analysis: a } = await api<{ analysis: Analysis }>(`/api/v1/ai/analyses/${pendingId}`)
        if (gone) return
        if (a.status !== 'pending') {
          apply(a)
          return
        }
      } catch {
        // Keep polling after a transient connection failure.
      }
      if (!gone) poll = setTimeout(check, 2500)
    }
    poll = setTimeout(check, 2500)
    return () => {
      gone = true
      clearInterval(tick)
      clearTimeout(poll)
    }
  }, [pendingId, apply])

  /** Send the photos (and, for a finished analysis, the person's correction) and take the answer. */
  async function ask(correction?: { previous: string; note: string }) {
    setError(null)
    setBusy(true)
    try {
      const form = new FormData()
      sent.current.forEach((b, i) => form.append('photo', b, `meal-${i + 1}.jpg`))
      if (correction) {
        form.append('previous', correction.previous)
        form.append('note', correction.note)
      }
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

  async function onFiles(chosen: File[], sharedTotal?: number) {
    if (!chosen.length) return
    if (chosen.length > MAX_PHOTOS) toast(t('photo.tooMany', { n: MAX_PHOTOS }), true)
    const files = chosen.slice(0, MAX_PHOTOS)
    setShareCount(sharedTotal && sharedTotal > files.length ? { used: files.length, total: sharedTotal } : null)
    setAnalysis(null)
    remember(null)
    setPreviews(files.map((f) => URL.createObjectURL(f)))
    setBusy(true)
    sent.current = await Promise.all(files.map(shrink))
    await ask()
  }

  /** The person says what the AI got wrong; it looks again. What is on screen stays until it has. */
  async function correct() {
    if (!analysis || !note.trim()) return
    await ask({ previous: analysis.id, note: note.trim() })
  }

  // A photo shared to the Android app from the gallery (OnSharePlugin): the app opens this page
  // with ?shared=1 and hands the picture over once, as if it had been chosen here.
  const shared = params.get('shared') === '1'
  useEffect(() => {
    if (!shared || !hasPlugin('OnShare')) return
    const u = new URL(window.location.href)
    u.searchParams.delete('shared')
    window.history.replaceState(window.history.state, '', u)
    callNative<{ data?: string; mime?: string; total?: number; images?: { data: string; mime?: string }[] }>('OnShare', 'take')
      .then((r) => {
        // several pictures shared at once come as `images`; an app from before that sends one
        const pics = r.images?.length ? r.images : r.data ? [{ data: r.data, mime: r.mime }] : []
        void onFiles(pics.map((p, i) => new File([Uint8Array.from(atob(p.data), (c) => c.charCodeAt(0))], `shared-${i + 1}.jpg`, { type: p.mime ?? 'image/jpeg' })), r.total)
      })
      .catch(() => toast(t('photo.sharedFailed'), true))
    // once, when the page opens: onFiles and t are the ones of that first render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared])

  async function cancel() {
    if (pending) await api(`/api/v1/ai/analyses/${pending.id}`, { method: 'DELETE' }).catch(() => {})
    remember(analysis?.id ?? pending?.result?.previousId ?? null)
    setPending(null)
    // a correction that was cancelled leaves the answer it was meant to correct
    if (!analysis) setPreviews([])
  }

  const working = busy || !!pending || !!resume
  const waited = pending && now ? Math.max(0, Math.round((now - new Date(pending.createdAt).getTime()) / 1000)) : 0

  const ready = readyItems(items)
  const total = energyOf(items)

  async function save() {
    if (!analysis) return
    setSaving(true)
    try {
      await api(`/api/v1/ai/analyses/${analysis.id}/confirm`, { body: { date, mealSlot: meal, items: ready.map((i) => (i.food ? { foodId: i.food.id, amount: i.amount!, unit: i.unit } : { custom: { name: i.estimate!.name, nutrients: i.estimate!.nutrients } })) } })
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
    setPreviews([])
    sent.current = []
    setShareCount(null)
  }

  const s = status.data
  const manualHref = `/add?date=${date}&meal=${meal}`

  const pictures = (one: string) =>
    previews.length > 1 ? (
      <div className="grid grid-cols-3 gap-2 mb-3">
        {previews.map((p) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={p} src={p} alt="" className="w-full aspect-square rounded-[var(--r-card)] object-cover" />
        ))}
      </div>
    ) : previews.length === 1 ? (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={previews[0]} alt="" className={'w-full rounded-[var(--r-card)] mb-3 object-cover ' + one} />
    ) : null
  const progress = working && (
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
  )
  const failure = error && (
    <div className="banner bad" role="alert">
      <Icon name="warning" />
      <div>
        {error.code === 'correction_in_progress' ? t('photo.correctionExists') : errorText(error, t)}
        <div className="mt-1"><Link className="text-acc-ink hit" href={manualHref}>{t('photo.fallback')}</Link></div>
      </div>
    </div>
  )

  return (
    <>
      <Header title={t('photo.title')} back={{ label: t('common.back'), to: '/' }} />
      {shareCount && <div className="banner" role="status"><Icon name="warning" /><span>{t('photo.sharedPartial', shareCount)}</span></div>}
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
                <input type="file" accept="image/*" capture="environment" className="sr-only" onChange={(e) => onFiles([...(e.target.files ?? [])])} disabled={busy || !!pending} />
              </label>
              <label className="btn">
                <Icon name="image" /> {t('photo.choose')}
                <input type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,image/avif" multiple className="sr-only" onChange={(e) => onFiles([...(e.target.files ?? [])])} disabled={busy || !!pending} data-testid="photo-input" />
              </label>
            </div>
          )}
          {!previews.length && !working && (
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
          {pictures(working ? 'max-h-48' : 'max-h-72')}
          {progress}
          {failure}
        </>
      )}

      {analysis && (
        <>
          {pictures('max-h-56')}
          <div className="banner" role="note"><Icon name="info" /><span>{t('photo.estimateWarning')}</span></div>
          {analysis.result?.correction && <div className="banner info" role="note"><Icon name="sparkles" /><span>{t('photo.correct.applied', { note: analysis.result.correction })}</span></div>}
          {!analysis.result?.isFood && <div className="card"><p className="mb-3">{t('photo.notFood')}</p><Link className="btn tinted" href={manualHref}>{t('photo.fallback')}</Link></div>}

          <MealReview items={items} onChange={setItems} ai />

          {(analysis.result?.uncertainties?.length ?? 0) > 0 && (
            <div className="card">
              <h2>{t('photo.uncertainties')}</h2>
              <ul className="list-disc ps-5 text-[0.9375rem] grid gap-1">{analysis.result?.uncertainties?.map((u, i) => <li key={i}>{u}</li>)}</ul>
            </div>
          )}

          {progress || (
            <div className="card">
              <label className="lbl" htmlFor="p-note">{t('photo.correct.title')}</label>
              <textarea id="p-note" className="field on2" rows={2} maxLength={MAX_NOTE} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t('photo.correct.placeholder')} />
              <p className="small muted mt-1 mb-3">{t('photo.correct.hint')}</p>
              <button className="btn tinted" onClick={correct} disabled={saving || !note.trim()}>{t('photo.correct.send')}</button>
            </div>
          )}
          {failure}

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
            <button className="btn primary mb-2" onClick={save} disabled={saving || working || ready.length === 0}>{t('photo.saveAll', { n: ready.length })}</button>
            <button className="btn" onClick={discard} disabled={working}>{t('photo.discard')}</button>
          </div>
        </>
      )}
    </>
  )
}
