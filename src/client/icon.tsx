/** The user-provided artwork is embedded into the browser module and packaged locally. */
import icon from '../../icon.webp'
export function DashboardIcon({ size = 28 }: { size?: number }) {
  return <img src={icon} width={size} height={size} alt="" aria-hidden="true" className="fd-dashboard-icon" />
}
/** Follow the native sidebar's expanded and collapsed icon sizes. */
export function SidebarDashboardIcon({ size = 16 }: { size?: number }) { return <DashboardIcon size={size} /> }
