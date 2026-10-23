/** The user-provided artwork is embedded into the browser module and packaged locally. */
import icon from '../../icon.webp'
export function DashboardIcon({ size = 28 }: { size?: number }) {
  return <img src={icon} width={size} height={size} alt="" aria-hidden="true" className="fd-dashboard-icon" />
}
/** Keep sidebar artwork compact while preserving the larger page heading. */
export function SidebarDashboardIcon() { return <DashboardIcon size={20} /> }
