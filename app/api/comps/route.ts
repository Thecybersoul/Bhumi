import { crud, dt, n, s } from '@/lib/crud'

export const dynamic = 'force-dynamic'

/* Comparable sales the team logs (from sale deeds, ECs, brokers). GET ?locality= via the list;
   POST {locality, price_cr, extent_guntas?, rate_per_sqft?, rate_per_acre_cr?, registered_on?, source?}.
   rate_per_acre_cr is worked out from price and extent when not given. */
const r = crud({
  table: 'comps',
  label: 'a comparable sale',
  order: 'registered_on',
  filters: ['locality', 'corridor', 'property_type'],
  clean: (b) => {
    if (!s(b.locality)) return 'locality is required'
    const price = n(b.price_cr)
    const guntas = n(b.extent_guntas)
    let acre = n(b.rate_per_acre_cr)
    let sqft = n(b.rate_per_sqft)
    if (acre === null && price && guntas) acre = Math.round((price / (guntas / 40)) * 1000) / 1000
    if (sqft === null && price && guntas) sqft = Math.round((price * 1e7) / (guntas * 1089))
    if (acre === null && sqft === null && price === null) return 'give a price, or a rate per acre or per sq ft'
    return { locality: s(b.locality, 120), corridor: s(b.corridor, 80), property_type: s(b.property_type, 40) || 'land', extent_guntas: guntas, price_cr: price, rate_per_sqft: sqft, rate_per_acre_cr: acre, source: s(b.source, 120), registered_on: dt(b.registered_on), lat: n(b.lat), lng: n(b.lng), notes: s(b.notes, 500) }
  },
})
export const { GET, POST, PATCH, DELETE } = r
