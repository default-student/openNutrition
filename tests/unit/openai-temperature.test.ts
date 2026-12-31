import { afterEach, describe, expect, it, vi } from 'vitest'
import { visionProvider, type AiConfig } from '@/modules/ai/providers'

const cfg = (model: string): AiConfig => ({
  provider: 'openai-compatible', ollamaBaseUrl: '', ollamaModel: '', baseUrl: 'https://ai.test/v1', apiKey: 'k', model,
  anthropicApiKey: '', anthropicModel: '', claudeCodeUrl: '', claudeCodeSecret: '', claudeCodeUserId: '', claudeCodeUserIds: [], thirdParty: true,
})
const ok = () => new Response(JSON.stringify({ choices: [{ message: { content: '{}' } }] }), { status: 200 })
const refused = () => new Response(JSON.stringify({ error: { message: "Unsupported value: 'temperature' does not support 0 with this model." } }), { status: 400 })

afterEach(() => vi.unstubAllGlobals())

describe('openai-compatible provider and temperature', () => {
  it('asks again without temperature when the model refuses 0, and remembers it', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body))
      bodies.push(body)
      return 'temperature' in body ? refused() : ok()
    })
    const signal = new AbortController().signal
    expect(await visionProvider(cfg('picky'))!.analyze('aGk=', signal)).toBe('{}')
    expect(await visionProvider(cfg('picky'))!.analyze('aGk=', signal)).toBe('{}')
    expect(bodies.map((b) => b.temperature)).toEqual([0, undefined, undefined])
  })

  it('sends the correction and both photos in one request', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) => ok())
    vi.stubGlobal('fetch', fetch)
    await visionProvider(cfg('vision'))!.analyze(['aGk=', 'b2s='], new AbortController().signal, 'de', {
      kind: 'meal', prompt: 'Die Banane wog 130 g.', schema: {},
    })
    expect(fetch).toHaveBeenCalledTimes(1)
    const { messages } = JSON.parse(String(fetch.mock.calls[0][1]?.body))
    expect(messages[0].content).toEqual([
      { type: 'text', text: expect.stringContaining('Die Banane wog 130 g.') },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,aGk=' } },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,b2s=' } },
    ])
  })

  it('keeps temperature 0 for models that take it, and passes other errors on', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return bodies.length === 1 ? ok() : new Response('{"error":{"message":"no credit"}}', { status: 400 })
    })
    const signal = new AbortController().signal
    await visionProvider(cfg('plain'))!.analyze('aGk=', signal)
    await expect(visionProvider(cfg('plain'))!.analyze('aGk=', signal)).rejects.toMatchObject({ kind: 'bad_response' })
    expect(bodies.map((b) => b.temperature)).toEqual([0, 0])
  })
})
