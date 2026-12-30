/** Current official reference rates; profile prices override by exact provider/model. */
import type { Rates, PricingReference } from '../shared/contracts.js'

export interface PriceSpec {
  reference: PricingReference; upper: Rates
  long?: { threshold: number; input: number; output: number }
  peak?: { readonly hours: readonly (readonly [number, number])[]; readonly weekdays: readonly number[]; readonly holidays?: readonly string[] }
}
const checkedAt = '2026-10-23'
const openai = 'https://developers.openai.com/api/docs/models/'
const claude = 'https://platform.claude.com/docs/en/about-claude/pricing'
const gemini = 'https://ai.google.dev/gemini-api/docs/pricing'
const deepseek = 'https://api-docs.deepseek.com/quick_start/pricing/'
const creditsSource = 'https://learn.chatgpt.com/docs/pricing'
/** Chinese statutory holidays in 2026, as Asia/Shanghai civil dates. */
const CHINA_HOLIDAYS_2026 = [
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05', '2026-10-06', '2026-10-07',
] as const
const entries = new Map<string, PriceSpec>()
const opencodeGoEntries = new Map<string, PriceSpec>()

function add(models: string[], label: string, source: string, rates: Rates, options: {
  writeMax?: number; upper?: Rates; notes?: string[]; long?: PriceSpec['long']; peak?: PriceSpec['peak']; credits?: [number, number, number]
} = {}): void {
  const credits = options.credits ? { input: options.credits[0], cacheRead: options.credits[1], output: options.credits[2] } : null
  const spec: PriceSpec = { reference: { kind: 'official', label, source, checkedAt, rates,
    notes: options.notes ?? [], credits, creditsSource: credits ? creditsSource : null },
    upper: options.upper ?? { ...rates, cacheWrite: options.writeMax ?? rates.cacheWrite },
    ...options.long ? { long: options.long } : {},
    ...options.peak ? { peak: options.peak } : {} }
  for (const model of models) entries.set(model, spec)
}
const long = { threshold: 272000, input: 2, output: 1.5 }
for (const [model, input, output, read, write, credits] of [
  ['gpt-6-astra', 10, 50, 1, 12.5, [250, 25, 1250]],
  ['gpt-6.1-sol', 2, 10, .1, 2.5, [50, 2.5, 250]],
  ['gpt-6-sol', 2, 10, .2, 2.5, [50, 5, 250]],
  ['gpt-6-luna', .1, .5, .01, .125, [2.5, .25, 12.5]],
  ['gpt-5.6-sol', 4, 20, .4, 5, [100, 10, 500]],
  ['gpt-5.6-terra', 2, 12, .2, 2.5, [50, 5, 300]],
  ['gpt-5.6-luna', .2, 1.2, .02, .25, [5, .5, 30]],
] as const) add([model], 'OpenAI Standard API', `${openai}${model}`, { input, output, cacheRead: read, cacheWrite: write },
  { long, writeMax: write * 2, credits: [...credits], notes: ['按 Standard 参考价；超过 272K 输入按每次请求应用长上下文倍率。',
    '缓存写入时长未记录时以 30 分钟至 12 小时价格显示区间；不含速度档位、区域、工具与折扣。'] })
add(['gpt-5.6'], 'OpenAI Standard API', `${openai}gpt-5.6-sol`, { input: 4, output: 20, cacheRead: .4, cacheWrite: 5 },
  { long, writeMax: 10, credits: [100, 10, 500], notes: ['gpt-5.6 为 gpt-5.6-sol 官方别名；当前参考价包含促销，不代表历史账单。'] })
for (const model of ['gpt-5.3-codex', 'gpt-5.2-codex']) add([model], 'OpenAI Standard API', `${openai}${model}`,
  { input: 1.75, output: 14, cacheRead: .175, cacheWrite: null },
  { notes: ['按官方页面列示的输入、缓存读取、输出价格估算；存在独立缓存写入记录时无法完整估算。'] })

for (const [models, input, output, read] of [
  [['claude-fable-5-1', 'claude-mythos-5-1'], 10, 50, .25],
  [['claude-opus-5-5'], 4, 20, .2],
  [['claude-sonnet-5-5'], 2, 10, .1],
  [['claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-7', 'claude-opus-4-6', 'claude-opus-4-5'], 5, 25, .5],
  [['claude-sonnet-5'], 2, 10, .2],
  [['claude-sonnet-4-6', 'claude-sonnet-4-5', 'claude-sonnet-4'], 3, 15, .3],
  [['claude-haiku-4-5'], 1, 5, .1],
] as const) add([...models], 'Claude Standard API', claude, { input, output, cacheRead: read, cacheWrite: input * 1.25 },
  { writeMax: input * 2, notes: ['文本标准价；缓存写入未记录有效期，显示 5 分钟至 1 小时的价格区间。', '不含 Batch、区域、工具或合作云平台差价。'] })
add(['claude-haiku-5-5'], 'Claude Standard API', claude, { input: .1, output: .5, cacheRead: .01, cacheWrite: .125 },
  { long: { threshold: 100000, input: 5, output: 5 }, writeMax: .2, notes: ['超过 100K 输入按每次请求应用 5 倍长上下文价格；缓存写入按 5 分钟至 1 小时区间。'] })

add(['gemini-2.5-pro'], 'Gemini Standard 文本 API', gemini, { input: 1.25, output: 10, cacheRead: .125, cacheWrite: null },
  { long: { threshold: 200000, input: 2, output: 1.5 }, notes: ['付费层文本价；超过 200K 输入按每次请求应用长上下文倍率。', '不含按小时缓存存储、音频、图像生成、搜索和免费额度。'] })
add(['gemini-2.5-flash'], 'Gemini Standard 文本 API', gemini, { input: .3, output: 2.5, cacheRead: .03, cacheWrite: null },
  { notes: ['付费层文本价；不含音频差价、按小时缓存存储、图像生成、搜索和免费额度。'] })
for (const [models, input, output, read] of [
  [['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4.1-flash', 'deepseek-v4-flash-vision-exp'], .15, .6, .003],
  [['deepseek-v4-pro', 'deepseek-v4.1-pro'], .66, 1.98, .022],
] as const) add([...models], 'DeepSeek API 峰谷价', deepseek, { input, output, cacheRead: read, cacheWrite: input },
  { upper: { input: input * 2, output: output * 2, cacheRead: read * 2, cacheWrite: input * 2 },
    peak: { hours: [[1, 4], [6, 10]], weekdays: [1, 2, 3, 4, 5], holidays: CHINA_HOLIDAYS_2026 },
    notes: ['按每次调用时间套用官方峰谷价；峰时为 UTC 周一至周五 01:00–04:00、06:00–10:00，中国法定节假日全天谷价。缓存写入按未命中输入计。'] })

const opencodeGo = 'https://opencode.ai/docs/console/models'
const opencodeGoCheckedAt = '2026-12-16'
const opencodeGoPeak = { hours: [[1, 4], [6, 10]] as readonly (readonly [number, number])[],
  weekdays: [1, 2, 3, 4, 5] as readonly number[] }
function addGo(models: string[], rates: Rates, options: { writeMax?: number; long?: PriceSpec['long']; peak?: boolean } = {}): void {
  const upper: Rates = options.peak ? { input: rates.input * 2, output: rates.output * 2,
    cacheRead: rates.cacheRead * 2, cacheWrite: rates.cacheWrite === null ? null : rates.cacheWrite * 2 }
    : { ...rates, cacheWrite: options.writeMax ?? rates.cacheWrite }
  const spec: PriceSpec = { reference: { kind: 'official', label: 'OpenCode Go 官方额度价', source: opencodeGo,
    checkedAt: opencodeGoCheckedAt, rates, notes: ['按 OpenCode Go 模型目录报价与调用时间套用峰谷倍率；不套用 DeepSeek 直接 API 的中国法定节假日例外。',
      ...options.long ? ['超过目录阈值时按每次请求的全部输入应用上下文倍率。'] : []], credits: null, creditsSource: null },
    upper, ...options.long ? { long: options.long } : {}, ...options.peak ? { peak: opencodeGoPeak } : {} }
  for (const model of models) opencodeGoEntries.set(model, spec)
}
for (const [models, input, output, read, write, options] of [
  [['deepseek-v4.1-flash'], .15, .6, .003, null, { peak: true }],
  [['deepseek-v4-pro'], .66, 1.98, .022, null, { peak: true }],
  [['deepseek-v4.1-flash-fast'], .3, 1.2, .006, null, {}],
  [['glm-5.3', 'glm-5.4'], 1.4, 4.4, .26, null, {}],
  [['glm-5.3-flash'], .15, .5, .03, null, {}],
  [['muse-spark-1.2-contributor', 'muse-spark-1.3-contributor'], .1, .2, .002, null, {}],
  [['grok-4.7'], 2, 6, .5, null, { long: { threshold: 200000, input: 2, output: 2 } }],
  [['minimax-m3'], .3, 1.2, .06, null, { long: { threshold: 512000, input: 2, output: 2 } }],
  [['minimax-m3.1-flash'], .15, .6, .015, null, {}],
  [['muse-ember-1.1-free', 'iceman-contributor-free', 'beam-contributor', 'subq-savant-1.4-free'], 0, 0, 0, 0, {}],
  [['gemini-4-argon'], 4, 20, .2, null, {}],
  [['hy4'], .834, 2.501, .042, null, {}],
  [['hy4-flash'], .07, .281, .003, null, {}],
  [['kimi-k3'], 3, 15, .3, 3, {}],
  [['kimi-k3.1-pro'], 2, 10, .2, 2, {}],
  [['longcat-2.5'], .3, 1.2, .006, 0, {}],
  [['mimo-v2.6-flash'], .14, .28, .0028, null, {}],
  [['mimo-v2.6-pro'], .435, .87, .003625, null, {}],
  [['minimax-m4'], .8, 3.1, .05, null, {}],
  [['qwen3.8-max'], 2, 6, .25, 2.5, {}],
  [['qwen3.8-flash'], .15, .47, .016, .2, {}],
  [['qwen3.7-plus'], .4, 1.6, .04, .5, { long: { threshold: 256000, input: 3, output: 3 } }],
  [['qwen4-max'], 1.5, 4.5, .075, 1.875, { writeMax: 3 }],
  [['step-5'], 1, 2.7, .1, null, {}],
  [['claude-haiku-5-5'], .1, .5, .01, .125, { long: { threshold: 100000, input: 5, output: 5 } }],
  [['gpt-5.6-luna'], .2, 1.2, .02, .25, { writeMax: .5, long: { threshold: 272000, input: 2, output: 1.5 } }],
  [['gpt-6-luna'], .1, .5, .01, .125, { writeMax: .25, long: { threshold: 272000, input: 2, output: 1.5 } }],
] as const) addGo([...models], { input, output, cacheRead: read, cacheWrite: write }, options)

/** Only exact catalog IDs and dated snapshots of known IDs match; unknown models remain unknown. */
export function officialPrice(model: string): PriceSpec | undefined {
  return entries.get(model) ?? entries.get(model.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, ''))
}
/** OpenCode Go prices match the provider route, not a model id shared with another vendor. */
export function opencodeGoPrice(model: string): PriceSpec | undefined {
  return opencodeGoEntries.get(model) ?? opencodeGoEntries.get(model.replace(/-(?:\d{4}-\d{2}-\d{2}|\d{8})$/, ''))
}
