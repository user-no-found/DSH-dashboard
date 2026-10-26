/** Mount the dashboard as a native global FnDSH panel, with lifecycle-owned styles. */
import type { Context } from '@deepseek-ai/cordis'
import type { ComponentType } from 'react'
import { Dashboard } from './dashboard.js'
import { SidebarDashboardIcon } from './icon.js'
import shell from './shell.css'
import cards from './cards.css'
import charts from './charts.css'
import responsive from './responsive.css'
import theme from './theme.css'
import range from './range.css'
import details from './details.css'
import { clearSnapshots } from './snapshot-cache.js'

/** Documented subset of the injected Slots service consumed by this plugin. */
interface DashboardClient extends Context {
  slots: {
    inject(name: 'main' | 'sidebar.panellist', setup: () => () => void): void
    register(options: { name: 'main' | 'sidebar.panellist'; key?: string; id?: string; order?: number; label?: () => string }, component: ComponentType): () => void
  }
}
export const inject = ['slots']
const panel = 'fndsh-dashboard'
/** Register native sidebar navigation and a session-independent main page. */
export function apply(ctx: DashboardClient): void {
  ctx.effect(() => () => clearSnapshots())
  ctx.effect(() => {
    const style = document.createElement('style')
    style.textContent = [shell, cards, charts, responsive, theme, range, details].join('\n')
    document.head.append(style)
    return () => style.remove()
  })
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel }, Dashboard))
  ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: panel, order: -10,
    label: () => '资源与用量' }, SidebarDashboardIcon))
}
