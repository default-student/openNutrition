import { readFile } from 'node:fs/promises'
import { getAnalysis, photoPaths } from '@/modules/ai/service'
import { withUser, type Params } from '@/server/api'
import { notFound, route } from '@/server/http'

/** A retained meal photo, to its owner only. `?i=1` and up for the further photos of the meal. */
export const GET = route<Params<{ id: string }>>(async (req, { params }) => {
  const { db, user } = await withUser(req)
  const a = await getAnalysis(db, user.id, (await params).id)
  const file = photoPaths(a)[Number(new URL(req.url).searchParams.get('i') ?? 0)]
  if (!file) throw notFound('photo')
  const data = await readFile(file).catch(() => null)
  if (!data) throw notFound('photo')
  return new Response(new Uint8Array(data), { headers: { 'content-type': 'image/jpeg', 'cache-control': 'private, no-store' } })
})
