import type { Catalog, Message } from './core'
import { approvals } from './messages/approvals'
import { artifacts } from './messages/artifacts'
import { browser } from './messages/browser'
import { chat } from './messages/chat'
import { common } from './messages/common'
import { composer } from './messages/composer'
import { elicitations } from './messages/elicitations'
import { feedback } from './messages/feedback'
import { firstRun } from './messages/firstRun'
import { help } from './messages/help'
import { home } from './messages/home'
import { connectors } from './messages/connectors'
import { memory } from './messages/memory'
import { menu } from './messages/menu'
import { models } from './messages/models'
import { notes } from './messages/notes'
import { notifications } from './messages/notifications'
import { runs } from './messages/runs'
import { settings } from './messages/settings'
import { sidebar } from './messages/sidebar'
import { system } from './messages/system'
import { voice } from './messages/voice'
import { websearch } from './messages/websearch'
import { typesafe } from './messages/typesafe'
import { usage } from './messages/usage'
import { work } from './messages/work'
import { workspace } from './messages/workspace'

export const CATALOGS = {
  common,
  menu,
  settings,
  chat,
  composer,
  sidebar,
  work,
  connectors,
  memory,
  notifications,
  notes,
  models,
  system,
  artifacts,
  browser,
  approvals,
  elicitations,
  workspace,
  runs,
  websearch,
  typesafe,
  voice,
  feedback,
  firstRun,
  help,
  usage,
  home,
} as const

type Parts = (typeof CATALOGS)[keyof typeof CATALOGS]['en']
type Merge<U> = (U extends unknown ? (part: U) => void : never) extends (part: infer I) => void
  ? I
  : never

export type EnglishMessages = Merge<Parts>

export type MessageKey = Extract<keyof EnglishMessages, string>

function merge(): Catalog<EnglishMessages> {
  const en: Record<string, Message> = {}
  const ko: Record<string, Message> = {}
  for (const part of Object.values(CATALOGS)) {
    Object.assign(en, part.en)
    Object.assign(ko, part.ko)
  }
  return { en: en as EnglishMessages, ko: ko as Catalog<EnglishMessages>['ko'] }
}

export const CATALOG = merge()
