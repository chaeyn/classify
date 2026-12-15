import { useT } from '../i18n'
import { ModelsProviders } from './ModelsProviders'

export function AccountSettings({ onOpenConnection }: { onOpenConnection?(): void } = {}) {
  const t = useT()
  return (
    <>
      <p className="settings-lede">{t('models.lede')}</p>
      <ModelsProviders onOpenConnection={onOpenConnection} />
    </>
  )
}
