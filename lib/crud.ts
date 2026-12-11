import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { createServiceClient } from '@/lib/supabase'

/* A small list/add/change/remove route for the plain tables of migration 035. `clean` returns the
   row to store (or an error string); a missing table reads as "apply migration 035". */
type D = Record<string, unknown>
export const s = (v: unknown, max = 200) => String(v ?? '').trim().slice(0, max)
export const n = (v: unknown) => (v === undefined || v === null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
export const dt = (v: unknown) => (v && /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null)
export const oneOf = <T extends string>(v: unknown, list: readonly T[], fallback: T): T => (list.includes(s(v) as T) ? (s(v) as T) : fallback)

const hint = (m: string) => (/relation|does not exist|schema cache|Could not find the table/i.test(m) ? 'This needs database migration 035.' : m)
export const jerr = (error: string, status = 400) => NextResponse.json({ error }, { status })

export function crud(opts: { table: string; label: string; order: string; clean: (b: D, existing?: D) => D | string; filters?: string[]; select?: string; limit?: number }) {
  const { table, label, order, clean, filters = [], select = '*', limit = 500 } = opts
  return {
    async GET(req: NextRequest) {
      const denied = await assertAdmin()
      if (denied) return denied
      let q = createServiceClient().from(table).select(select).order(order, { ascending: false }).limit(limit)
      for (const f of filters) {
        const v = req.nextUrl.searchParams.get(f)
        if (v) q = q.eq(f, v)
      }
      const { data, error } = await q
      return error ? jerr(hint(error.message), 500) : NextResponse.json({ items: data ?? [] })
    },
    async POST(req: NextRequest) {
      const denied = await assertAdmin()
      if (denied) return denied
      const me = await currentUser()
      const b = (await req.json().catch(() => null)) as D | null
      if (!b) return jerr('Invalid request body')
      const row = clean(b)
      if (typeof row === 'string') return jerr(row)
      const { data, error } = await createServiceClient().from(table).insert({ ...row, created_by: me?.name ?? 'ERP' }).select('*').single()
      if (error) return jerr(hint(error.message), 500)
      await logActivity({ action: 'create', entity_type: table, entity_id: String((data as D).id), entity_label: label, summary: `Added ${label}` }, me)
      return NextResponse.json({ ok: true, item: data }, { status: 201 })
    },
    async PATCH(req: NextRequest) {
      const denied = await assertAdmin()
      if (denied) return denied
      const id = req.nextUrl.searchParams.get('id')
      const b = (await req.json().catch(() => null)) as D | null
      if (!id || !b) return jerr('id and a body are required')
      const sb = createServiceClient()
      const { data: old } = await sb.from(table).select('*').eq('id', id).maybeSingle()
      if (!old) return jerr('Not found', 404)
      const row = clean({ ...(old as D), ...b }, old as D)
      if (typeof row === 'string') return jerr(row)
      const { data, error } = await sb.from(table).update(row).eq('id', id).select('*').maybeSingle()
      if (error) return jerr(hint(error.message), 500)
      return data ? NextResponse.json({ ok: true, item: data }) : jerr('Not found', 404)
    },
    async DELETE(req: NextRequest) {
      const denied = await assertAdmin()
      if (denied) return denied
      const id = req.nextUrl.searchParams.get('id')
      if (!id) return jerr('id required')
      const { error } = await createServiceClient().from(table).delete().eq('id', id)
      return error ? jerr(hint(error.message), 500) : NextResponse.json({ ok: true })
    },
  }
}
