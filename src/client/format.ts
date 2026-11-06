/** Presentation formatting only; all totals and prices are computed by the Host. */
const usable = (value: number | null | undefined): value is number => typeof value === 'number' && Number.isFinite(value)
export const count = (value: number | null | undefined): string => !usable(value) ? '—' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 }).format(value)
export const compact = (value: number | null | undefined): string => !usable(value) ? '—' : new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
export const percent = (value: number | null | undefined): string => !usable(value) || value < 0 ? '—' : `${value.toFixed(1)}%`
export const bytes = (value: number | null | undefined): string => !usable(value) || value < 0 ? '—'
  : value >= 1e12 ? `${(value / 1e12).toFixed(2)} TB` : `${(value / 1e9).toFixed(1)} GB`
export const money = (value: number | null | undefined): string => !usable(value) || value < 0 ? '暂不可估算'
  : value > 0 && value < .000001 ? '< $0.000001' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: value < .01 ? 6 : 4 }).format(value)
export const colors = Array.from({ length: 8 }, (_, index) => `var(--fd-series-${index})`)
