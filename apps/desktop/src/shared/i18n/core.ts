const LANGUAGES = ['en', 'ko'] as const

export type Language = (typeof LANGUAGES)[number]

export type LanguagePreference = 'system' | Language

type Plural = { readonly one: string; readonly other: string }

export type Message = string | Plural

export type Params = Readonly<Record<string, string | number>>

export type Messages = Readonly<Record<string, Message>>

export type Catalog<E extends Messages> = {
  readonly en: E
  readonly ko: { readonly [K in keyof E]?: Message }
}

export const DEFAULT_LANGUAGE: Language = 'en'

export function defineMessages<const E extends Messages>(
  en: E,
  ko: { readonly [K in keyof E]?: Message },
): Catalog<E> {
  return { en, ko }
}

function isLanguage(value: unknown): value is Language {
  return value === 'en' || value === 'ko'
}

export function isLanguagePreference(value: unknown): value is LanguagePreference {
  return value === 'system' || isLanguage(value)
}

export function systemLanguage(preferred: readonly string[]): Language {
  const first = preferred.find((tag) => tag.trim() !== '')
  return first?.trim().toLowerCase().split(/[-_]/)[0] === 'ko' ? 'ko' : 'en'
}

export function resolveLanguage(
  preference: LanguagePreference,
  preferred: readonly string[],
): Language {
  return preference === 'system' ? systemLanguage(preferred) : preference
}

export function localeTag(language: Language, preferred: readonly string[]): string {
  const first = preferred.find((tag) => tag.trim() !== '')?.trim()
  if (first && first.toLowerCase().split(/[-_]/)[0] === language) {
    try {
      return Intl.getCanonicalLocales(first.replace(/_/g, '-'))[0] ?? language
    } catch {
      return language
    }
  }
  return language
}

const pluralRules = new Map<Language, Intl.PluralRules>()

function pluralCategory(language: Language, count: number): 'one' | 'other' {
  let rules = pluralRules.get(language)
  if (!rules) {
    rules = new Intl.PluralRules(language)
    pluralRules.set(language, rules)
  }
  return rules.select(count) === 'one' ? 'one' : 'other'
}

export function formatMessage(message: Message, language: Language, params?: Params): string {
  const template =
    typeof message === 'string'
      ? message
      : message[pluralCategory(language, Number(params?.['count'] ?? 0))]
  if (!params) return template
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : whole,
  )
}

export function placeholders(message: Message): string[] {
  const texts = typeof message === 'string' ? [message] : [message.one, message.other]
  const names = new Set<string>()
  for (const text of texts)
    for (const match of text.matchAll(/\{(\w+)\}/g)) if (match[1]) names.add(match[1])
  return [...names].sort()
}

export function missingKeys<E extends Messages>(catalog: Catalog<E>): string[] {
  return Object.keys(catalog.en).filter((key) => catalog.ko[key] === undefined)
}

type Translator<K extends string> = (key: K, params?: Params) => string

export function createTranslator<E extends Messages>(
  catalog: Catalog<E>,
  language: () => Language,
): Translator<Extract<keyof E, string>> {
  return (key, params) => {
    const lang = language()
    const message = (lang === 'ko' ? catalog.ko[key] : undefined) ?? catalog.en[key]
    if (message === undefined) return key
    return formatMessage(message, message === catalog.en[key] ? 'en' : lang, params)
  }
}
