import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { logActivity } from '@/lib/activity'
import { createServiceClient } from '@/lib/supabase'
import { ensureContact } from '@/lib/contacts'
import { getProperties, getTransactions } from '@/lib/db'
import { sendEmail } from '@/lib/gmail'
import { ASSOCIATE_NAME, INVITE_TTL_MS, emailOk, hashToken, labelOf, newInviteToken, type PortalType } from '@/lib/associates'

export const dynamic = 'force-dynamic'

/* Bhumi Associates, the team's side (migration 031). Admin only.
   GET                         associates with their access, plus the people and records to pick from
   POST {action:'invite', contact_id? | name, email, phone?, agency?, rera_number?}
   POST {action:'resend' | 'suspend' | 'reinstate' | 'remove', contact_id}
   POST {action:'grant', contact_id, entity_type:'property'|'transaction', entity_id, side}
   POST {action:'revoke', contact_id, entity_type, entity_id}

   An invite is a one-time link (7 days). Its token is shown once, in the
   response, and emailed from info@ when Gmail is connected; only its hash is stored. */

const bad = (error: string, status = 400) => NextResponse.json({ error }, { status })
const siteOrigin = (req: NextRequest) => req.nextUrl.origin.replace('://bhumiestates.in', '://www.bhumiestates.in')

export async function GET() {
  const denied = await assertAdmin()
  if (denied) return denied
  const sb = createServiceClient()
  const { data: accounts, error } = await sb.from('associate_accounts').select('id, contact_id, email, status, invite_expires_at, last_login_at, created_at')
  if (error) return bad(/associate_accounts|portal|side/.test(error.message) ? 'Bhumi Associates needs database migration 031. Open Setup and apply pending updates.' : error.message, 500)
  const ids = (accounts ?? []).map((a) => a.contact_id)
  const [{ data: contacts }, { data: links }, props, deals] = await Promise.all([
    ids.length ? sb.from('contacts').select('id, name, phone, agency, rera_number, agent_status').in('id', ids) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    ids.length ? sb.from('contact_links').select('contact_id, entity_type, entity_id, entity_label, side, role').eq('portal', true).in('contact_id', ids) : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    getProperties({ admin: true }),
    getTransactions(),
  ])
  const byId = new Map((contacts ?? []).map((c) => [String(c.id), c]))
  const { data: pool } = await sb.from('contacts').select('id, name, phone, agency').contains('roles', ['Agent']).order('name').limit(300)
  const taken = new Set(ids)
  return NextResponse.json({
    associates: (accounts ?? []).map((a) => ({
      ...a,
      contact: byId.get(a.contact_id) ?? null,
      access: (links ?? []).filter((l) => l.contact_id === a.contact_id),
    })),
    candidates: (pool ?? []).filter((c) => !taken.has(c.id)),
    records: {
      property: props.source === 'live' ? props.data.map((p) => ({ id: p.id, label: `${p.code} · ${p.title}` })) : [],
      transaction: deals.source === 'live' ? deals.data.map((t) => ({ id: t.id, label: `${t.reference} · ${t.property_label}` })) : [],
    },
  })
}

async function sendInvite(req: NextRequest, to: string, name: string, token: string, by: string) {
  const url = `${siteOrigin(req)}/partner/invite/${token}`
  try {
    await sendEmail({
      to: [to],
      cc: [],
      subject: `You're invited to ${ASSOCIATE_NAME} by Bhumi Estates`,
      text: `Hello ${name.split(' ')[0] || ''},\n\nBhumi Estates has invited you to ${ASSOCIATE_NAME}, a private portal where you can follow the listings and deals you are working on with us, add notes and share documents.\n\nSet your password and sign in here (the link works once and expires in 7 days):\n${url}\n\nOnce set up, you can sign in any time at ${siteOrigin(req)}/partner/login.\n\n${by}\nBhumi Estates`,
      senderName: by,
      attachments: [],
    })
    return { url, emailed: true }
  } catch {
    return { url, emailed: false }
  }
}

export async function POST(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const me = await currentUser()
  const by = me?.name ?? 'Bhumi Estates'
  const body = (await req.json().catch(() => null)) as Record<string, unknown> | null
  if (!body) return bad('Invalid request body')
  const sb = createServiceClient()
  const contactId = String(body.contact_id ?? '')

  try {
    switch (body.action) {
      case 'invite': {
        const email = String(body.email ?? '').trim().toLowerCase()
        if (!emailOk(email)) return bad('A valid email address is needed: it is their login.')
        let cid = contactId
        if (!cid) {
          const name = String(body.name ?? '').trim()
          if (!name) return bad('A name is needed.')
          cid = (await ensureContact({ name, phone: String(body.phone ?? ''), email, company: String(body.agency ?? ''), role: 'Agent', source: ASSOCIATE_NAME })) ?? ''
          if (!cid) return bad('Could not create the contact. Has migration 015 been applied?', 500)
          const extra: Record<string, unknown> = {}
          if (body.agency) extra.agency = String(body.agency).slice(0, 160)
          if (body.rera_number) extra.rera_number = String(body.rera_number).slice(0, 60)
          if (Object.keys(extra).length) await sb.from('contacts').update(extra).eq('id', cid)
        }
        const { data: have } = await sb.from('associate_accounts').select('id').or(`contact_id.eq.${cid},email.eq.${email}`).limit(1)
        if (have?.length) return bad('That person (or email) already has an associate account.')
        const { data: c } = await sb.from('contacts').select('name').eq('id', cid).maybeSingle()
        if (!c) return bad('No such contact', 404)
        const token = newInviteToken()
        const { error } = await sb.from('associate_accounts').insert({ contact_id: cid, email, status: 'invited', invite_hash: hashToken(token), invite_expires_at: new Date(Date.now() + INVITE_TTL_MS).toISOString(), created_by: by })
        if (error) return bad(error.message, 500)
        const sent = await sendInvite(req, email, c.name, token, by)
        await logActivity({ action: 'create', entity_type: 'contact', entity_id: cid, entity_label: c.name, summary: `Invited ${c.name} to ${ASSOCIATE_NAME}` }, me)
        return NextResponse.json({ ok: true, contact_id: cid, invite_url: sent.url, emailed: sent.emailed }, { status: 201 })
      }

      case 'resend': {
        const { data: a } = await sb.from('associate_accounts').select('id, email, status').eq('contact_id', contactId).maybeSingle()
        if (!a) return bad('No such associate', 404)
        if (a.status === 'active') return bad('They have already set a password. Use their sign-in page; there is nothing to resend.')
        const { data: c } = await sb.from('contacts').select('name').eq('id', contactId).maybeSingle()
        const token = newInviteToken()
        await sb.from('associate_accounts').update({ invite_hash: hashToken(token), invite_expires_at: new Date(Date.now() + INVITE_TTL_MS).toISOString(), updated_at: new Date().toISOString() }).eq('id', a.id)
        const sent = await sendInvite(req, a.email, c?.name ?? '', token, by)
        return NextResponse.json({ ok: true, invite_url: sent.url, emailed: sent.emailed })
      }

      case 'suspend':
      case 'reinstate': {
        const { data: a } = await sb.from('associate_accounts').select('id, status, password_hash').eq('contact_id', contactId).maybeSingle()
        if (!a) return bad('No such associate', 404)
        const next = body.action === 'suspend' ? 'suspended' : a.password_hash ? 'active' : 'invited'
        await sb.from('associate_accounts').update({ status: next, updated_at: new Date().toISOString() }).eq('id', a.id)
        await logActivity({ action: 'update', entity_type: 'contact', entity_id: contactId, entity_label: ASSOCIATE_NAME, summary: `${body.action === 'suspend' ? 'Suspended' : 'Reinstated'} an associate's access` }, me)
        return NextResponse.json({ ok: true, status: next })
      }

      case 'remove': {
        await sb.from('contact_links').update({ portal: false, side: '' }).eq('contact_id', contactId).eq('portal', true)
        await sb.from('associate_accounts').delete().eq('contact_id', contactId)
        await logActivity({ action: 'delete', entity_type: 'contact', entity_id: contactId, entity_label: ASSOCIATE_NAME, summary: `Removed an associate's login and all their access` }, me)
        return NextResponse.json({ ok: true })
      }

      case 'grant': {
        const type = String(body.entity_type) as PortalType
        const id = String(body.entity_id ?? '')
        const side = String(body.side ?? '')
        if (type !== 'property' && type !== 'transaction') return bad('Associates can be given listings and deals.')
        if (side !== 'Buyer side' && side !== 'Seller side') return bad('Choose Buyer side or Seller side.')
        if (!id) return bad('Choose a record.')
        const { data: a } = await sb.from('associate_accounts').select('id').eq('contact_id', contactId).maybeSingle()
        if (!a) return bad('Invite them first: only associates with an account can be given access.')
        let label = ''
        if (type === 'property') {
          const { data: p } = await sb.from('properties').select('code, title').eq('id', id).maybeSingle()
          if (!p) return bad('No such listing', 404)
          label = labelOf('property', p, '')
        } else {
          const { data: t } = await sb.from('transactions').select('reference, property_label').eq('id', id).maybeSingle()
          if (!t) return bad('No such deal', 404)
          label = labelOf('transaction', t, '')
        }
        const { error } = await sb.from('contact_links').upsert({ contact_id: contactId, entity_type: type, entity_id: id, entity_label: label, role: 'Agent', portal: true, side, created_by: by }, { onConflict: 'contact_id,entity_type,entity_id' })
        if (error) return bad(error.message, 500)
        await logActivity({ action: 'link', entity_type: type, entity_id: id, entity_label: label, summary: `Gave an associate access (${side})` }, me)
        return NextResponse.json({ ok: true })
      }

      case 'revoke': {
        const type = String(body.entity_type ?? '')
        const id = String(body.entity_id ?? '')
        await sb.from('contact_links').update({ portal: false, side: '' }).eq('contact_id', contactId).eq('entity_type', type).eq('entity_id', id)
        await logActivity({ action: 'unlink', entity_type: type === 'transaction' ? 'transaction' : 'property', entity_id: id, entity_label: '', summary: 'Took away an associate’s access' }, me)
        return NextResponse.json({ ok: true })
      }

      default:
        return bad('Unknown action')
    }
  } catch (e) {
    return bad((e as Error).message, 500)
  }
}
