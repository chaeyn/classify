import {
  ArrowDown,
  ArrowUp,
  Bell,
  ChartNoAxesColumn,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Cloud,
  CloudDownload,
  Code,
  Cpu,
  Copy,
  Download,
  Ellipsis,
  Eye,
  EyeOff,
  File,
  FileArchive,
  FileAudio,
  FileCode,
  FileSpreadsheet,
  FileText,
  FileType,
  FileVideo,
  Folder,
  Globe,
  GripVertical,
  HardDrive,
  House,
  Image,
  Inbox,
  Info,
  KeyRound,
  ListTodo,
  LayoutGrid,
  Moon,
  Maximize2,
  MessageSquare,
  Mic,
  MicOff,
  Minimize2,
  Monitor,
  PanelLeft,
  PanelRight,
  Paperclip,
  Pencil,
  Phone,
  PhoneOff,
  Pin,
  Plus,
  Printer,
  Reply,
  RotateCw,
  Search,
  Settings,
  Share,
  Shield,
  Smartphone,
  Smile,
  Sparkles,
  Sun,
  SquarePen,
  Terminal,
  Trash2,
  TriangleAlert,
  User,
  Users,
  Volume2,
  Wrench,
  X,
  Zap,
  ZoomIn,
  ZoomOut,
  type LucideIcon,
} from 'lucide-react'
import type { ReactNode } from 'react'

const ICONS = {
  sidebar: PanelLeft,
  panelRight: PanelRight,
  search: Search,
  compose: SquarePen,
  inbox: Inbox,
  bell: Bell,
  chevronDown: ChevronDown,
  chevronRight: ChevronRight,
  chevronLeft: ChevronLeft,
  plus: Plus,
  mic: Mic,
  micOff: MicOff,
  phone: Phone,
  phoneOff: PhoneOff,
  speaker: Volume2,
  arrowUp: ArrowUp,
  arrowDown: ArrowDown,
  copy: Copy,
  check: Check,
  reply: Reply,
  edit: Pencil,
  retry: RotateCw,
  refresh: RotateCw,
  smile: Smile,
  share: Share,
  settings: Settings,
  usage: ChartNoAxesColumn,
  close: X,
  more: Ellipsis,
  paperclip: Paperclip,
  pin: Pin,
  file: File,
  filePdf: FileType,
  fileText: FileText,
  fileCode: FileCode,
  code: Code,
  sparkles: Sparkles,
  fileArchive: FileArchive,
  fileAudio: FileAudio,
  fileVideo: FileVideo,
  fileSpreadsheet: FileSpreadsheet,
  fileDocument: FileText,
  folder: Folder,
  image: Image,
  download: Download,
  cloud: Cloud,
  cloudDownload: CloudDownload,
  zoomIn: ZoomIn,
  zoomOut: ZoomOut,
  printer: Printer,
  clock: Clock,
  chip: Cpu,
  bolt: Zap,
  shield: Shield,
  terminal: Terminal,
  trash: Trash2,
  globe: Globe,
  tool: Wrench,
  subagents: Users,
  alert: TriangleAlert,
  grip: GripVertical,
  chevronUp: ChevronUp,
  chat: MessageSquare,
  maximize: Maximize2,
  restore: Minimize2,
  eye: Eye,
  eyeOff: EyeOff,
  computer: Monitor,
  info: Info,
  home: House,
  listTodo: ListTodo,
  moon: Moon,
  sun: Sun,
  hardDrive: HardDrive,
  smartphone: Smartphone,
  user: User,
  providerApiKey: KeyRound,
  apps: LayoutGrid,
} satisfies Record<string, LucideIcon>

const DRAWN = {
  stop: <rect x="6" y="6" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />,
  providerChatgpt: (
    <>
      <circle cx="10" cy="10" r="2.2" />
      <path d="M10 3.5a2.6 2.6 0 0 1 2.25 3.9M15.6 6.75a2.6 2.6 0 0 1-2.25 3.9M15.6 13.25a2.6 2.6 0 0 1-4.5 0M10 16.5a2.6 2.6 0 0 1-2.25-3.9M4.4 13.25a2.6 2.6 0 0 1 2.25-3.9M4.4 6.75a2.6 2.6 0 0 1 4.5 0" />
    </>
  ),
  providerClaude: (
    <>
      <path d="M10 3.5v13M3.5 10h13M5.4 5.4l9.2 9.2M14.6 5.4l-9.2 9.2" />
    </>
  ),
} satisfies Record<string, ReactNode>

export type IconName = keyof typeof ICONS | keyof typeof DRAWN

function isDrawn(name: IconName): name is keyof typeof DRAWN {
  return name in DRAWN
}

const FALLBACK_ICON: IconName = 'fileCode'

export function isIconName(name: unknown): name is IconName {
  return typeof name === 'string' && (Object.hasOwn(DRAWN, name) || Object.hasOwn(ICONS, name))
}

export function Icon({ name: requested, size = 16 }: { name: IconName; size?: number }) {
  const name = isIconName(requested) ? requested : FALLBACK_ICON
  if (isDrawn(name)) {
    return (
      <svg
        className="icon"
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {DRAWN[name]}
      </svg>
    )
  }
  const Glyph = ICONS[name]
  return <Glyph className="icon" size={size} aria-hidden="true" focusable="false" />
}
