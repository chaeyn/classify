import {
  languageStore,
  useLanguagePreference,
  useT,
  type LanguagePreference,
  type MessageKey,
} from '../i18n'
import { SettingsSegmented } from './SettingsSegmented'

const LANGUAGES: { id: LanguagePreference; label: MessageKey }[] = [
  { id: 'system', label: 'settings.language.system' },
  { id: 'en', label: 'settings.language.en' },
  { id: 'ko', label: 'settings.language.ko' },
]

function isLanguageChoice(value: string): value is LanguagePreference {
  return LANGUAGES.some((language) => language.id === value)
}

export function LanguagePicker() {
  const t = useT()
  const preference = useLanguagePreference()
  return (
    <SettingsSegmented
      label={t('settings.language')}
      value={preference}
      choices={LANGUAGES.map(({ id, label }) => ({
        id,
        label: t(label),
        lang: id === 'system' ? undefined : id,
      }))}
      onValueChange={(value) => {
        if (isLanguageChoice(value)) languageStore.set(value)
      }}
    />
  )
}
