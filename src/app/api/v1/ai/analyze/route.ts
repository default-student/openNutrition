import { MAX_PHOTOS } from '@/modules/ai/schema'
import { analyzeMealPhoto, correctionSchema } from '@/modules/ai/service'
import { sendTo } from '@/modules/push/service'
import { translator } from '@/i18n/all'
import { withUser } from '@/server/api'
import { config } from '@/server/config'
import { HttpError, json, limit, route } from '@/server/http'
import { LIMITS } from '@/server/ratelimit'

/**
 * A meal from its photos: field "photo", once per picture, up to MAX_PHOTOS. To correct a finished
 * analysis, send "previous" (its id) and "note" (what is different); the photos can be left out
 * then, and the kept ones are used.
 */
export const POST = route(async (req) => {
  const { db, user } = await withUser(req)
  limit('ai-analyze', user.id, LIMITS.aiAnalyze)
  const max = config().MAX_UPLOAD_MB * 1048576
  const declared = Number(req.headers.get('content-length') ?? 0)
  if (declared > max * MAX_PHOTOS + 64 * 1024) throw new HttpError(413, 'too_large', `The photo is larger than ${config().MAX_UPLOAD_MB} MB`)
  let form: FormData
  try {
    form = await req.formData()
  } catch {
    throw new HttpError(400, 'invalid_upload', 'Send the photo as multipart/form-data field "photo"')
  }
  const files = form.getAll('photo').filter((f): f is File => f instanceof File)
  const previous = form.get('previous')
  if (!files.length && !previous) throw new HttpError(400, 'invalid_upload', 'Missing field "photo"')
  if (files.length > MAX_PHOTOS) throw new HttpError(400, 'too_many_photos', `At most ${MAX_PHOTOS} photos of one meal`)
  if (files.some((f) => f.size > max)) throw new HttpError(413, 'too_large', `The photo is larger than ${config().MAX_UPLOAD_MB} MB`)
  let correction
  if (previous != null || form.get('note') != null) {
    const c = correctionSchema.safeParse({ previousId: previous, note: form.get('note') })
    if (!c.success) throw new HttpError(400, 'invalid_input', 'A correction needs "previous", the id of the analysis, and "note", at most 500 characters')
    correction = c.data
  }
  const photos: Buffer[] = []
  for (const f of files) photos.push(Buffer.from(await f.arrayBuffer()))
  const { analysis, done } = await analyzeMealPhoto(db, user, photos, {
    correction,
    // a slow model finished after the page stopped waiting: tell the phone
    onLate: (a) => {
      if (a.status !== 'done' && a.status !== 'failed') return
      const t = translator(user.locale)
      void sendTo(db, user.id, { title: t('photo.title'), body: t(a.status === 'done' ? 'photo.push.done' : 'photo.push.failed'), tag: `photo-${a.id}`, url: `/photo?a=${a.id}` }).catch(() => {})
    },
  })
  return json({ analysis }, { status: done ? 201 : 202 })
})
