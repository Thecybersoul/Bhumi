import type Anthropic from '@anthropic-ai/sdk'
import { documentBytes } from '../document-files'
import { HAS_TOKEN, PSEUDONYM_NOTE, Pseudonyms, streamReveal } from './pseudonyms'
import type { ToolContext } from './tools'

/* ═══════════════════════════════════════════════════════════
   A second brain for the assistant: any OpenAI-compatible chat
   endpoint (Gemini's free tier by default; also Groq, OpenRouter,
   an Ollama or OpenJarvis server).

   The conversation stays in Anthropic's message shape everywhere
   else: the browser and the app store it, the tool loop reads it,
   and Claude takes it as is. This file only translates that shape
   to chat-completions on the way out and back again on the way in,
   so neither client changes and the two providers share one loop.
   ═══════════════════════════════════════════════════════════ */

type Msg = Anthropic.Beta.Messages.BetaMessageParam
type Tool = Anthropic.Beta.Messages.BetaTool
type AnyBlock = Record<string, unknown>

export const DEFAULT_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'
// Tried in order. A model that is overloaded or gone is skipped for a while, so one busy
// preview model doesn't slow every request. Comma-separate ASSISTANT_MODEL to change it.
export const DEFAULT_MODEL = 'gemini-flash-latest,gemini-flash-lite-latest'

export interface CompatConfig {
  baseUrl: string
  apiKey: string
  models: string[]
}

export function compatConfig(): CompatConfig | null {
  const apiKey = process.env.ASSISTANT_API_KEY || process.env.GEMINI_API_KEY
  if (!apiKey) return null
  return {
    apiKey,
    baseUrl: (process.env.ASSISTANT_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    models: (process.env.ASSISTANT_MODEL || DEFAULT_MODEL).split(',').map((m) => m.trim()).filter(Boolean),
  }
}

/** Which brain runs the assistant. Claude wins when both are set. */
export function assistantProvider(): 'anthropic' | 'compat' | null {
  if (process.env.ANTHROPIC_API_KEY) return 'anthropic'
  return compatConfig() ? 'compat' : null
}

export class CompatError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message)
  }
}

/* ─── Documents ────────────────────────────────────────────────
   Claude reads a stored document through the Files API, so the
   history carries a file id. There is no such store here, so the
   history carries the ERP's own document id in the same slot and
   the bytes are fetched again on each turn. The conversation the
   browser posts stays small either way (Vercel caps it at 4.5 MB). */

const DOC_REF = 'erp-doc:'
const MAX_MEDIA_BYTES = 8 * 1024 * 1024

function docKind(doc: { name: string; mime?: string | null }): 'pdf' | 'image' | 'text' | null {
  const mime = (doc.mime || '').toLowerCase()
  if (mime === 'application/pdf' || /\.pdf$/i.test(doc.name)) return 'pdf'
  if (/^image\/(jpeg|png|gif|webp)$/.test(mime)) return 'image'
  return mime.startsWith('text/') ? 'text' : null
}

export async function readDocumentRef(id: string, allowPrivate = false): ReturnType<ToolContext['readDocument']> {
  const got = await documentBytes(id, { allowPrivate })
  if ('error' in got) return got
  const { doc, bytes } = got
  const kind = docKind(doc)
  if (!kind) return { error: `${doc.name} is ${doc.mime || 'an unknown type'}; only PDFs, images (JPEG, PNG, GIF, WebP) and text can be read. Ask for a PDF or photo.` }
  const note = `Document: ${doc.name} (id ${doc.id}, category ${doc.category || 'Other'}, filed on ${doc.entity_label || doc.entity_type})`
  if (kind === 'text') return { note, blocks: [{ type: 'text', text: bytes.toString('utf8').slice(0, 100_000) }] }
  if (bytes.length > MAX_MEDIA_BYTES) return { error: `${doc.name} is ${(bytes.length / 1048576).toFixed(1)} MB; this model reads files up to ${MAX_MEDIA_BYTES / 1048576} MB.` }
  const source = { type: 'file' as const, file_id: `${DOC_REF}${doc.id}` }
  return { note, blocks: kind === 'pdf' ? [{ type: 'document', source, title: doc.name }] : [{ type: 'image', source }] }
}

/* ─── Anthropic shape → chat-completions ───────────────────── */

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }
type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | Part[] }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }
interface ToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
  /** Provider extras that must travel back, e.g. Gemini's thought signature. */
  extra_content?: unknown
}

const blocksOf = (content: unknown): AnyBlock[] =>
  typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? (content as AnyBlock[]) : []

async function mediaPart(block: AnyBlock, cache: Map<string, Part>, allowPrivate: boolean): Promise<Part> {
  const source = (block.source ?? {}) as AnyBlock
  if (source.type === 'base64') return { type: 'image_url', image_url: { url: `data:${source.media_type};base64,${source.data}` } }
  if (source.type === 'url') return { type: 'image_url', image_url: { url: String(source.url) } }
  const ref = String(source.file_id ?? '')
  if (!ref.startsWith(DOC_REF)) return { type: 'text', text: '[An earlier attachment that is no longer available. Read the document again if it is needed.]' }
  const id = ref.slice(DOC_REF.length)
  const hit = cache.get(id)
  if (hit) return hit
  const got = await documentBytes(id, { allowPrivate })
  let part: Part
  if ('error' in got) part = { type: 'text', text: `[Document ${id} could not be opened: ${got.error}]` }
  else {
    const mime = docKind(got.doc) === 'pdf' ? 'application/pdf' : (got.doc.mime || 'image/jpeg').toLowerCase()
    part = { type: 'image_url', image_url: { url: `data:${mime};base64,${got.bytes.toString('base64')}` } }
  }
  cache.set(id, part)
  return part
}

const isMedia = (b: AnyBlock) => b.type === 'image' || b.type === 'document'

export async function toChatMessages(system: string, messages: Msg[], allowPrivate = false, pseudo = new Pseudonyms()): Promise<ChatMessage[]> {
  const out: ChatMessage[] = [{ role: 'system', content: system }]
  const cache = new Map<string, Part>()

  for (const m of messages) {
    const blocks = blocksOf(m.content)

    if (m.role === 'assistant') {
      const text = pseudo.hide(
        blocks
          .filter((b) => b.type === 'text')
          .map((b) => String(b.text ?? ''))
          .join('')
      )
      const calls: ToolCall[] = blocks
        .filter((b) => b.type === 'tool_use')
        .map((b) => ({
          id: String(b.id),
          type: 'function',
          function: { name: String(b.name), arguments: pseudo.hide(JSON.stringify(b.input ?? {})) },
          ...(b.extra_content !== undefined ? { extra_content: b.extra_content } : {}),
        }))
      if (!text && !calls.length) continue
      out.push({ role: 'assistant', content: text || null, ...(calls.length ? { tool_calls: calls } : {}) })
      continue
    }

    // A user turn: tool results answer the calls first (a tool message
    // is text only, so any file a tool returned rides in the user
    // message that follows), then whatever the person wrote.
    const parts: Part[] = []
    for (const b of blocks) {
      if (b.type !== 'tool_result') continue
      const inner = blocksOf(b.content)
      const text = inner
        .map((x) => (x.type === 'text' ? String(x.text ?? '') : isMedia(x) ? '[The file itself follows in the next message.]' : ''))
        .filter(Boolean)
        .join('\n')
      out.push({ role: 'tool', tool_call_id: String(b.tool_use_id), content: pseudo.hide(text || (b.is_error ? 'Error' : 'Done')) })
      for (const x of inner) if (isMedia(x)) parts.push(await mediaPart(x, cache, allowPrivate))
    }
    for (const b of blocks) {
      if (b.type === 'text' && b.text) parts.push({ type: 'text', text: pseudo.hide(String(b.text)) })
      else if (isMedia(b)) parts.push(await mediaPart(b, cache, allowPrivate))
    }
    if (!parts.length) continue
    const onlyText = parts.every((p) => p.type === 'text')
    out.push({ role: 'user', content: onlyText ? parts.map((p) => (p as { text: string }).text).join('\n\n') : parts })
  }
  return out
}

/** A conversation that began on the compatible provider, made safe to
 *  hand to Claude: provider extras dropped, ERP document references
 *  (which the Files API would reject) turned into a line of text. */
export function forAnthropic(messages: Msg[]): Msg[] {
  const fix = (b: AnyBlock): AnyBlock => {
    if (b.type === 'tool_use' && 'extra_content' in b) {
      const { extra_content: _dropped, ...rest } = b
      return rest
    }
    if (isMedia(b) && String((b.source as AnyBlock | undefined)?.file_id ?? '').startsWith(DOC_REF)) {
      const id = String((b.source as AnyBlock).file_id).slice(DOC_REF.length)
      return { type: 'text', text: `[Document ${id} was read earlier. Use read_document again if it is needed.]` }
    }
    if (b.type === 'tool_result' && Array.isArray(b.content)) return { ...b, content: (b.content as AnyBlock[]).map(fix) }
    return b
  }
  return messages.map((m) => (Array.isArray(m.content) ? ({ ...m, content: (m.content as unknown as AnyBlock[]).map(fix) } as unknown as Msg) : m))
}

/* ─── One streamed round ───────────────────────────────────── */

export interface RoundResult {
  /** The reply as Anthropic content blocks: text, then tool_use. */
  blocks: AnyBlock[]
  /** Tool call ids that must not run, with why (bad JSON, or a placeholder the model made up). */
  malformed: Map<string, string>
  stop: 'tool_use' | 'end' | 'length' | 'filtered'
}

interface RoundInput {
  cfg: CompatConfig
  system: string
  tools: Tool[]
  messages: Msg[]
  onText: (text: string) => void
  onTool: (id: string, name: string) => void
  /** May private (WhatsApp/Instagram) documents be re-read? See lib/social.ts. */
  allowPrivate?: boolean
}

const RETRIES = 1
const HEADERS_TIMEOUT_MS = 40_000
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Models that just failed for a reason that is not about this request, and until when. */
const cooling = new Map<string, number>()
const COOL_MS: Record<number, number> = { 503: 60_000, 429: 60_000, 500: 30_000, 502: 30_000, 504: 30_000, 404: 600_000 }

async function post(cfg: CompatConfig, body: Record<string, unknown>): Promise<Response> {
  const now = Date.now()
  const live = cfg.models.filter((m) => (cooling.get(m) ?? 0) < now)
  const order = live.length ? live : cfg.models
  let last: CompatError | null = null

  for (let i = 0; i < order.length; i++) {
    const model = order[i]
    const more = i < order.length - 1
    for (let attempt = 0; ; attempt++) {
      // A stalled connection must end in an error the person can read, not a spinner.
      const ctl = new AbortController()
      const timer = setTimeout(() => ctl.abort(), HEADERS_TIMEOUT_MS)
      let res: Response
      try {
        res = await fetch(`${cfg.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.apiKey}` },
          body: JSON.stringify({ ...body, model }),
          cache: 'no-store',
          signal: ctl.signal,
        })
      } catch {
        clearTimeout(timer)
        last = new CompatError(`${model} did not answer within ${HEADERS_TIMEOUT_MS / 1000} seconds.`, 504)
        cooling.set(model, Date.now() + COOL_MS[504])
        break
      }
      clearTimeout(timer)
      if (res.ok && res.body) return res

      const raw = await res.text().catch(() => '')
      let detail = raw.slice(0, 400)
      try {
        const j = JSON.parse(raw) as unknown
        const e = (Array.isArray(j) ? j[0] : j) as { error?: { message?: string } | string }
        detail = (typeof e?.error === 'string' ? e.error : e?.error?.message) || detail
      } catch {
        /* not JSON; keep the raw text */
      }
      last = new CompatError(detail || `The model endpoint answered ${res.status}.`, res.status)

      // The key or the request is wrong: another model will not help.
      if (res.status === 400 || res.status === 401 || res.status === 403) throw last
      const cool = COOL_MS[res.status]
      if (!cool) throw last
      if (more) {
        cooling.set(model, Date.now() + cool)
        break
      }
      // Last model standing: one short wait for a busy moment to pass, then give up.
      if (res.status !== 404 && attempt < RETRIES) {
        const after = Number(res.headers.get('retry-after'))
        await sleep(Math.min(Number.isFinite(after) && after > 0 ? after * 1000 : 3000, 10_000))
        continue
      }
      cooling.set(model, Date.now() + cool)
      throw last
    }
  }
  throw last ?? new CompatError('No model is configured.', 500)
}

export async function compatRound({ cfg, system, tools, messages, onText, onTool, allowPrivate = false }: RoundInput): Promise<RoundResult> {
  const pseudo = new Pseudonyms()
  const res = await post(cfg, {
    stream: true,
    messages: await toChatMessages(system + PSEUDONYM_NOTE, messages, allowPrivate, pseudo),
    tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.input_schema } })),
    tool_choice: 'auto',
  })

  const shown = streamReveal(pseudo, onText)
  let text = ''
  let finish = ''
  const calls: { id: string; name: string; args: string; extra?: unknown; announced: boolean }[] = []
  const byIndex = new Map<number, number>()

  const handle = (line: string) => {
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') return
    let chunk: { choices?: { delta?: AnyBlock; finish_reason?: string | null }[]; error?: { message?: string } }
    try {
      chunk = JSON.parse(data)
    } catch {
      return
    }
    if (chunk.error) throw new CompatError(chunk.error.message || 'The model stopped with an error.', 500)
    const choice = chunk.choices?.[0]
    if (!choice) return
    if (choice.finish_reason) finish = choice.finish_reason
    const delta = choice.delta ?? {}
    if (typeof delta.content === 'string' && delta.content) {
      text += delta.content
      shown.push(delta.content)
    }
    for (const tc of (Array.isArray(delta.tool_calls) ? delta.tool_calls : []) as AnyBlock[]) {
      const fn = (tc.function ?? {}) as { name?: string; arguments?: string }
      // Providers disagree on how a streamed call is keyed: by index,
      // by a fresh id, or neither (the whole call in one chunk).
      let at = typeof tc.index === 'number' ? byIndex.get(tc.index) : undefined
      // The same index carrying a new id and name is a second call.
      if (at !== undefined && typeof tc.id === 'string' && tc.id && fn.name && calls[at].id && calls[at].id !== tc.id) at = undefined
      if (at === undefined) {
        const continues = typeof tc.index !== 'number' && !tc.id && !fn.name && calls.length
        if (continues) at = calls.length - 1
        else {
          calls.push({ id: '', name: '', args: '', announced: false })
          at = calls.length - 1
          if (typeof tc.index === 'number') byIndex.set(tc.index, at)
        }
      }
      const call = calls[at as number]
      if (typeof tc.id === 'string' && tc.id) call.id = tc.id
      if (fn.name) call.name += fn.name
      if (typeof fn.arguments === 'string') call.args += fn.arguments
      if (tc.extra_content !== undefined) call.extra = tc.extra_content
      if (!call.announced && call.name) {
        if (!call.id) call.id = `call_${Date.now().toString(36)}_${at}_${Math.random().toString(36).slice(2, 8)}`
        call.announced = true
        onTool(call.id, call.name)
      }
    }
  }

  const reader = (res.body as ReadableStream<Uint8Array>).getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    let nl: number
    while ((nl = buffer.indexOf('\n')) >= 0) {
      handle(buffer.slice(0, nl).trimEnd())
      buffer = buffer.slice(nl + 1)
    }
  }
  if (buffer.trim()) handle(buffer.trim())
  shown.flush()
  text = pseudo.reveal(text)

  const blocks: AnyBlock[] = []
  const malformed = new Map<string, string>()
  if (text) blocks.push({ type: 'text', text })
  for (const c of calls) {
    if (!c.name) continue
    // Put the real phone numbers and emails back before the tool sees the arguments.
    const args = pseudo.reveal(c.args)
    let input: unknown = {}
    try {
      input = args.trim() ? JSON.parse(args) : {}
    } catch {
      malformed.set(c.id, 'the arguments were not valid JSON')
    }
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      input = {}
      malformed.set(c.id, 'the arguments were not a JSON object')
    } else if (HAS_TOKEN.test(args)) {
      malformed.set(c.id, 'it used a [phone-…] or [email-…] placeholder that was never shown; use only placeholders you were given')
    }
    blocks.push({ type: 'tool_use', id: c.id, name: c.name, input, ...(c.extra !== undefined ? { extra_content: c.extra } : {}) })
  }
  const hasCalls = blocks.some((b) => b.type === 'tool_use')
  return {
    blocks,
    malformed,
    stop: finish === 'length' ? 'length' : finish === 'content_filter' ? 'filtered' : hasCalls ? 'tool_use' : 'end',
  }
}
