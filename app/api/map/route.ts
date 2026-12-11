import { crud, oneOf, s } from '@/lib/crud'

export const dynamic = 'force-dynamic'

/* Parcels, zones, corridors, infrastructure and competitor sites, drawn once as GeoJSON.
   POST {kind, name, geojson, property_id?, props?}. Rendered with Mapbox's free tier. */
const KINDS = ['parcel', 'zone', 'corridor', 'infra', 'competitor'] as const
const r = crud({
  table: 'map_shapes',
  label: 'a map shape',
  order: 'created_at',
  filters: ['kind', 'property_id'],
  clean: (b) => {
    if (!s(b.name)) return 'name is required'
    const g = b.geojson as { type?: string } | undefined
    if (!g || typeof g !== 'object' || !['Point', 'LineString', 'Polygon', 'MultiPolygon', 'Feature', 'FeatureCollection'].includes(String(g.type))) return 'geojson must be a GeoJSON object'
    if (JSON.stringify(g).length > 200_000) return 'geojson is too large (200 KB max)'
    return { kind: oneOf(b.kind, KINDS, 'parcel'), name: s(b.name, 160), property_id: s(b.property_id) || null, geojson: g, props: typeof b.props === 'object' && b.props ? b.props : {} }
  },
})
export const { GET, POST, PATCH, DELETE } = r
