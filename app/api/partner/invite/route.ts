import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createServiceClient } from '@/lib/supabase'
import { hashPassword, passwordProblem } from '@/lib/users'
import { ASSOCIATE_COOKIE, ASSOCIATE_SESSION_SECONDS, createAssociateSession, hashToken, throttled } from '@/lib/associates'

export const dynamic = 'force-dynamic'

/* The invite link. GET says whose invite it is (so the page can greet them);
   POST sets the password and signs them in. Only the token's hash is stored,
   it works once, and it expires after 7 days. */

async function findInvite(token: string) {
  if (!token || token.length < 30) return null
  const sb = createServiceClient()
  const { data: a } = await sb.from('associate_accounts').select('id, contact_id, email, status, invite_expires_at').eq('invite_hash', hashToken(token)).maybeSingle()
  if (!a || a.status === 'suspended' || !a.invite_expires_at || new Date(a.invite_expires_at).getTime() < Date.now()) return null
  const { data: c } = await sb.from('contacts').select('name').eq('id', a.contact_id).maybeSingle()
  return { id: a.id, email: a.email, name: c?.name ?? '' }
}

export async function GET(req: NextRequest) {
  const found = await findInvite(req.nextUrl.searchParams.get('token') ?? '')
  if (!found) return NextResponse.json({ error: 'This invitation link is not valid any more. Ask Bhumi Estates to send a new one.' }, { status: 404 })
  return NextResponse.json({ name: found.name, email: found.email })
}

export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
  if (throttled(`inv:${ip}`, 12)) return NextResponse.json({ error: 'Too many attempts. Try again in a few minutes.' }, { status: 429 })
  const body = (await req.json().catch(() => null)) as { token?: unknown; password?: unknown } | null
  const found = await findInvite(String(body?.token ?? ''))
  if (!found) return NextResponse.json({ error: 'This invitation link is not valid any more. Ask Bhumi Estates to send a new one.' }, { status: 404 })
  const password = String(body?.password ?? '')
  const problem = passwordProblem(password)
  if (problem) return NextResponse.json({ error: problem }, { status: 400 })

  const sb = createServiceClient()
  const { error } = await sb
    .from('associate_accounts')
    .update({ password_hash: await hashPassword(password), status: 'active', invite_hash: null, invite_expires_at: null, last_login_at: new Date().toISOString(), updated_at: new Date().toISOString() })
    .eq('id', found.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const token = await createAssociateSession(found.id)
  if (!token) return NextResponse.json({ error: 'Your password is set. Please sign in.' }, { status: 200 })
  ;(await cookies()).set(ASSOCIATE_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: ASSOCIATE_SESSION_SECONDS, path: '/' })
  return NextResponse.json({ ok: true })
}
