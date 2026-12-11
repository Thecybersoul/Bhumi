import { NextRequest, NextResponse } from 'next/server'
import { assertAdmin, currentUser } from '@/lib/auth'
import { associateLeaderboard, leaderboard, listingText, lostAnalysis, marketStats, morningBrief, ownerReport, pitchPack, pricingFor, scoredLeads } from '@/lib/insights'

export const dynamic = 'force-dynamic'

/* Read-only intelligence over the ERP's own data. GET ?kind=
   brief [&person=]         what needs action today
   lead_scores [&limit=]    open leads ranked 0–100 with the reasons
   market [&locality=]      comps by locality, quarterly trend
   pricing &property_id=    ask vs comps, recommended ask, negotiation range
   lost                     why deals and leads are lost, who is worth re-engaging
   owner_report &property_id= [&days=]   what to tell the landowner (no buyer names)
   pitch &property_id=      facts for a mandate pitch
   listing_text &property_id=   copy for the free portal postings
   leaderboard [&period=YYYY-MM]   advisors against targets
   associates               associate leaderboard */
export async function GET(req: NextRequest) {
  const denied = await assertAdmin()
  if (denied) return denied
  const p = req.nextUrl.searchParams
  const kind = p.get('kind') ?? ''
  const pid = p.get('property_id') ?? ''
  const need = () => NextResponse.json({ error: 'property_id required' }, { status: 400 })
  const missing = () => NextResponse.json({ error: 'No such listing' }, { status: 404 })
  try {
    switch (kind) {
      case 'brief': {
        const me = await currentUser()
        return NextResponse.json(await morningBrief(p.get('person') ?? me?.name ?? undefined))
      }
      case 'lead_scores':
        return NextResponse.json({ leads: await scoredLeads(Math.min(100, Number(p.get('limit')) || 25)) })
      case 'market':
        return NextResponse.json(await marketStats(p.get('locality') ?? undefined))
      case 'lost':
        return NextResponse.json(await lostAnalysis())
      case 'leaderboard':
        return NextResponse.json(await leaderboard(p.get('period') && /^\d{4}-\d{2}$/.test(p.get('period')!) ? p.get('period')! : undefined))
      case 'associates':
        return NextResponse.json({ associates: await associateLeaderboard() })
      case 'pricing':
      case 'owner_report':
      case 'pitch':
      case 'listing_text': {
        if (!pid) return need()
        const r = kind === 'pricing' ? await pricingFor(pid) : kind === 'owner_report' ? await ownerReport(pid, Math.min(90, Number(p.get('days')) || 7)) : kind === 'pitch' ? await pitchPack(pid) : await listingText(pid)
        return r ? NextResponse.json(r) : missing()
      }
      default:
        return NextResponse.json({ error: 'kind must be brief, lead_scores, market, pricing, lost, owner_report, pitch, listing_text, leaderboard or associates' }, { status: 400 })
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
