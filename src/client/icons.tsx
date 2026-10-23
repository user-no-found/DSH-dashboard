/** Small outline glyphs used consistently in resource and activity cards. */
const paths = {
  cpu: 'M8 8h8v8H8z M5 9H2m3 6H2m20-6h-3m3 6h-3M9 5V2m6 3V2M9 22v-3m6 3v-3 M5 5h14v14H5z',
  memory: 'M4 7h16v10H4z M7 10v4m4-4v4m4-4v4 M7 17v3m5-3v3m5-3v3',
  gpu: 'm13 2-9 12h7l-1 8 10-13h-8z',
  disk: 'M5 4h14l3 12v4H2v-4z M3 15h18 M16 18h2',
  git: 'M6 3v12a4 4 0 0 0 4 4h6 M18 7v4a4 4 0 0 1-4 4H6 M6 3a2 2 0 1 0 0 .1 M18 3a2 2 0 1 0 0 .1 M18 17a2 2 0 1 0 0 .1',
  token: 'M12 3C6 3 3 5 3 7s3 4 9 4 9-2 9-4-3-4-9-4z M3 7v5c0 2 3 4 9 4s9-2 9-4V7 M3 12v5c0 2 3 4 9 4s9-2 9-4v-5',
  chart: 'M4 3v17h17 M8 15l4-5 4 2 5-7',
  refresh: 'M20 7v5h-5 M4 17v-5h5 M6 7a7 7 0 0 1 12-1l2 3 M4 15l2 3a7 7 0 0 0 12-1',
  activity: 'M2 12h5l3-8 4 16 3-8h5',
}
export type IconName = keyof typeof paths
/** Render an accessible decorative icon; its surrounding text owns the label. */
export function Icon({ name, size = 20 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>
}
