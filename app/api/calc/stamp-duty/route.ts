import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin } from '@/lib/auth'
import { loadRates, stampDuty } from '@/lib/finance'

export const dynamic = 'force-dynamic'

/* GET ?consideration_cr=&guidance_cr=&area=urban|rural
   Karnataka stamp duty, cess, surcharge, registration fee and the buyer's
   s.194-IA TDS, with the rates used. Rates are defaults for the CA to confirm. */
export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  await loadRates()
  const p = req.nextUrl.searchParams
  const consideration = Number(p.get('consideration_cr'))
  if (!(consideration > 0)) return NextResponse.json({ error: 'consideration_cr (the sale price in crore) is required' }, { status: 400 })
  const guidance = Number(p.get('guidance_cr')) || 0
  return NextResponse.json(stampDuty({ consideration_cr: consideration, guidance_cr: guidance, area: p.get('area') === 'rural' ? 'rural' : 'urban' }))
}
