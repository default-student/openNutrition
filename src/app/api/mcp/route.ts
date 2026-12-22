// MCP for an AI assistant (Claude Code, Claude Desktop, any client that speaks Streamable HTTP):
// POST /api/mcp with a JSON-RPC message and `Authorization: Bearer on_…`, a token made in
// Settings with "Assistant: read diary" and, to log food, "Assistant: log food".
//
// Stateless: every request stands alone, the answer is plain JSON, there is no session id and no
// event stream (GET answers 405, which the protocol allows). The token decides which tools are
// listed; the tools themselves are in src/modules/mcp/tools.ts. See docs/MCP.md.
import { getDb } from '@/db'
import { INSTRUCTIONS, toolError, toolsFor, type ToolCtx } from '@/modules/mcp/tools'
import { authenticate } from '@/server/session'

const PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

type Id = string | number | null
interface Rpc {
  jsonrpc?: string
  id?: Id
  method?: string
  params?: Record<string, unknown>
}

const reply = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(data === null ? null : JSON.stringify(data), { status, headers: { ...(data === null ? {} : { 'content-type': 'application/json; charset=utf-8' }), 'cache-control': 'no-store', ...headers } })
const rpcError = (id: Id, code: number, message: string) => ({ jsonrpc: '2.0', id, error: { code, message } })
const httpError = (status: number, message: string, headers: Record<string, string> = {}) => reply(rpcError(null, -32000, message), status, headers)

async function handle(ctx: ToolCtx, scopes: string[], m: Rpc): Promise<object | null> {
  const id = m.id ?? null
  if (m.jsonrpc !== '2.0' || typeof m.method !== 'string') return rpcError(id, -32600, 'Not a JSON-RPC 2.0 request')
  // a notification (no id) is never answered
  if (m.id === undefined) return null
  const ok = (result: unknown) => ({ jsonrpc: '2.0', id, result })
  const tools = toolsFor(scopes)
  switch (m.method) {
    case 'initialize': {
      const asked = m.params?.protocolVersion
      return ok({
        protocolVersion: typeof asked === 'string' && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'opennutrition', title: 'openNutrition', version: process.env.NEXT_PUBLIC_APP_VERSION ?? '0.0.0' },
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return ok({})
    case 'tools/list':
      return ok({
        tools: tools.map((t) => ({
          name: t.name,
          title: t.title,
          description: t.description,
          inputSchema: t.input(ctx.user),
          annotations: { title: t.title, readOnlyHint: t.readOnly, destructiveHint: !!t.destructive, openWorldHint: false },
        })),
      })
    case 'tools/call': {
      const tool = tools.find((t) => t.name === m.params?.name)
      if (!tool) return rpcError(id, -32602, `Unknown tool: ${String(m.params?.name)}`)
      const text = (data: unknown, isError = false) => ok({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }], isError })
      try {
        const args = tool.args(ctx.user).parse(m.params?.arguments ?? {})
        return text(await tool.run(ctx, args as never))
      } catch (e) {
        // a wrong argument or a refused action is the tool's answer, so the assistant can correct itself
        const said = toolError(e)
        if (said) return text(said, true)
        console.error(e)
        return text('Something went wrong on the server.', true)
      }
    }
    default:
      return rpcError(id, -32601, `Method not found: ${m.method}`)
  }
}

export async function POST(req: Request): Promise<Response> {
  // a token only: a page that rides on somebody's session cookie gets nothing here
  if (!req.headers.get('authorization')?.startsWith('Bearer ')) return httpError(401, 'Send an API token: Authorization: Bearer on_…', { 'www-authenticate': 'Bearer' })
  try {
    const db = await getDb()
    const auth = await authenticate(db, req)
    if (!auth || auth.via !== 'token') return httpError(401, 'This token is not valid (revoked?)', { 'www-authenticate': 'Bearer error="invalid_token"' })
    const scopes = auth.scopes ?? []
    if (!toolsFor(scopes).length) return httpError(403, 'This token is not for an assistant: make one in Settings with "Assistant: read diary"')
    let message: unknown
    try {
      message = await req.json()
    } catch {
      return reply(rpcError(null, -32700, 'Parse error'), 400)
    }
    const ctx = { db, user: auth.user, authorization: req.headers.get('authorization') ?? undefined }
    if (Array.isArray(message)) {
      if (!message.length || message.length > 20) return reply(rpcError(null, -32600, 'A batch holds 1 to 20 messages'), 400)
      const out = []
      for (const one of message) {
        const r = await handle(ctx, scopes, (one ?? {}) as Rpc)
        if (r) out.push(r)
      }
      return out.length ? reply(out) : reply(null, 202)
    }
    const r = await handle(ctx, scopes, (message ?? {}) as Rpc)
    return r ? reply(r) : reply(null, 202)
  } catch (e) {
    console.error(e)
    return httpError(500, 'Something went wrong')
  }
}

const notAllowed = () => httpError(405, 'POST only: this server keeps no stream and no session', { allow: 'POST' })
export const GET = notAllowed
export const DELETE = notAllowed
