const base = { 'aria-hidden': true, viewBox: '0 0 24 24', fill: 'none' } as const

export const SearchIcon = ({ size = 15 }: { size?: number }) => (
  <svg {...base} width={size} height={size} stroke="var(--gray)" strokeWidth={2} strokeLinecap="round">
    <circle cx="11" cy="11" r="7" />
    <path d="m20 20-3.5-3.5" />
  </svg>
)
export const GearIcon = () => (
  <svg {...base} width={18} height={18} stroke="var(--ink)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
)
export const PlusIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...base} width={size} height={size} stroke="var(--gray-dark)" strokeWidth={1.8} strokeLinecap="round">
    <path d="M12 5v14M5 12h14" />
  </svg>
)
export const ShieldIcon = () => (
  <svg {...base} width={14} height={14} stroke="var(--gray-dark)" strokeWidth={1.8} strokeLinejoin="round">
    <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z" />
    <path d="M9 12l2 2 4-4" strokeLinecap="round" />
  </svg>
)
export const CubeIcon = () => (
  <svg {...base} width={14} height={14} stroke="var(--gray-dark)" strokeWidth={1.8} strokeLinejoin="round">
    <path d="M12 3l8 4.5v9L12 21l-8-4.5v-9z" />
    <path d="M12 12l8-4.5M12 12v9M12 12L4 7.5" />
  </svg>
)
export const ChevronIcon = ({ right = false }: { right?: boolean }) => (
  <svg {...base} width={12} height={12} stroke="var(--gray)" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <path d={right ? 'M9 6l6 6-6 6' : 'M6 9l6 6 6-6'} />
  </svg>
)
export const SendIcon = () => (
  <svg {...base} width={16} height={16} stroke="var(--paper)" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 19V5M5 12l7-7 7 7" />
  </svg>
)
export const FolderIcon = ({ size = 22 }: { size?: number }) => (
  <svg {...base} width={size} height={size} stroke="var(--ink)" strokeWidth={1.8} strokeLinejoin="round">
    <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
  </svg>
)
export const CloseIcon = () => (
  <svg {...base} width={16} height={16} stroke="var(--ink)" strokeWidth={2} strokeLinecap="round">
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
)
export const MoreIcon = () => (
  <svg aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="var(--gray-dark)">
    <path d="M5 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM12 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6zM19 10.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z" />
  </svg>
)
export const Spinner = ({ color, label, size = 11 }: { color: string; label: string; size?: number }) => (
  <svg className="spinner" role="img" aria-label={label} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={4} strokeLinecap="round">
    <path d="M12 3a9 9 0 1 1-9 9" />
  </svg>
)
export const CheckIcon = ({ label }: { label: string }) => (
  <svg role="img" aria-label={label} width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="var(--gray)" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 6 9 17l-5-5" />
  </svg>
)
export const TickIcon = () => (
  <svg className="tick" aria-hidden="true" width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 12l5 5L20 6" />
  </svg>
)
export const CircleIcon = ({ label }: { label: string }) => (
  <svg role="img" aria-label={label} width={12} height={12} viewBox="0 0 24 24" fill="none" stroke="var(--gray)" strokeWidth={2}>
    <circle cx="12" cy="12" r="9" />
  </svg>
)
export const PinIcon = ({ label }: { label: string }) => (
  <svg role="img" aria-label={label} width={13} height={13} viewBox="0 0 24 24" fill="none" stroke="var(--gray)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}>
    <path d="M9 4h6l-1 6 4 4H6l4-4zM12 14v7" />
  </svg>
)
export const ClockIcon = () => (
  <svg {...base} width={12} height={12} stroke="var(--gray)" strokeWidth={2} strokeLinecap="round">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </svg>
)
export const FileIcon = () => (
  <svg {...base} width={18} height={18} stroke="var(--ink)" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}>
    <path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z" />
    <path d="M14 3v6h6M8 13h8M8 17h5" />
  </svg>
)
export const RefreshIcon = () => (
  <svg {...base} width={14} height={14} stroke="var(--gray-dark)" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" style={{ flex: 'none' }}>
    <path d="M21 12a9 9 0 1 1-3-6.7L21 8" />
    <path d="M21 3v5h-5" />
  </svg>
)
export const EditIcon = () => (
  <svg {...base} width={14} height={14} stroke="var(--ink)" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 20h9" />
    <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
  </svg>
)
export const SideIcon = ({ side }: { side: 'left' | 'right' }) => (
  <svg {...base} width={18} height={18} stroke="var(--gray)" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
    <rect x="3.5" y="5" width="17" height="14" rx="3" />
    <path d={`M${side === 'left' ? 9.5 : 14.5} 5v14`} />
  </svg>
)
