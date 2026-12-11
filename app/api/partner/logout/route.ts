import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { ASSOCIATE_COOKIE } from '@/lib/associates'

export const dynamic = 'force-dynamic'

export async function POST() {
  ;(await cookies()).set(ASSOCIATE_COOKIE, '', { httpOnly: true, path: '/', maxAge: 0 })
  return NextResponse.json({ ok: true })
}
