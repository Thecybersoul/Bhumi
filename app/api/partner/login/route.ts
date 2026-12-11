import { NextRequest, NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createServiceClient } from '@/lib/supabase'
import { randomBytes } from 'node:crypto'
import { hashPassword, verifyPassword } from '@/lib/users'
import { ASSOCIATE_COOKIE, ASSOCIATE_SESSION_SECONDS, clearThrottle, createAssociateSession, throttled } from '@/lib/associates'

export const dynamic = 'force-dynamic'

let dummy: Promise<string> | null = null
const dummyHash = () => (dummy ??= hashPassword(randomBytes(12).toString('hex')))

/* Bhumi Associates sign-in. The same answer for "no such account", "wrong
   password", "not set up yet" and "suspended", so it cannot be used to find
   out who has an account. */
export async function POST(req: NextRequest) {
  const ip = req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown'
  const body = (await req.json().catch(() => null)) as { email?: unknown; password?: unknown } | null
  const email = String(body?.email ?? '').trim().toLowerCase()
  const password = String(body?.password ?? '')
  if (throttled(`ip:${ip}`) || (email && throttled(`em:${email}`, 6))) {
    return NextResponse.json({ error: 'Too many attempts. Try again in a few minutes.' }, { status: 429 })
  }
  const fail = () => NextResponse.json({ error: 'Incorrect email or password.' }, { status: 401 })
  if (!email || !password) return fail()

  const sb = createServiceClient()
  const { data: a } = await sb.from('associate_accounts').select('id, status, password_hash').eq('email', email).maybeSingle()
  // Always spend the time of a hash check, so a missing account is not faster than a wrong password.
  const matches = await verifyPassword(password, a?.password_hash ?? (await dummyHash()))
  const ok = matches && !!a?.password_hash
  if (!a || !ok || a.status !== 'active') return fail()

  const token = await createAssociateSession(a.id)
  if (!token) return NextResponse.json({ error: 'Sign-in is not available right now.' }, { status: 503 })
  clearThrottle(`ip:${ip}`)
  clearThrottle(`em:${email}`)
  await sb.from('associate_accounts').update({ last_login_at: new Date().toISOString() }).eq('id', a.id)
  ;(await cookies()).set(ASSOCIATE_COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax', maxAge: ASSOCIATE_SESSION_SECONDS, path: '/' })
  return NextResponse.json({ ok: true })
}
