/** Presentation formatting only; all totals and prices are computed by the Host. */
export const count = (value: number | null | undefined): string => value == null ? '—' : new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 0 }).format(value)
export const compact = (value: number): string => new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: 1 }).format(value)
export const percent = (value: number | null | undefined): string => value == null ? '—' : `${value.toFixed(1)}%`
export const bytes = (value: number | null | undefined): string => value == null ? '—' : value >= 1e12 ? `${(value / 1e12).toFixed(2)} TB` : `${(value / 1e9).toFixed(1)} GB`
export const money = (value: number | null | undefined): string => value == null ? '暂不可估算' : value > 0 && value < .000001 ? '< $0.000001' : new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: value < .01 ? 6 : 4 }).format(value)
export const colors = Array.from({ length: 8 }, (_, index) => `var(--fd-series-${index})`)
