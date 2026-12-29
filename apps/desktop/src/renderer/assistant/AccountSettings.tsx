import { useState } from 'react'
import { useT } from '../i18n'
import { ModelsDirectory } from './ModelsDirectory'
import { ModelsProviders } from './ModelsProviders'
import { NewBotDefaultCard } from './NewBotDefaultCard'

export function AccountSettings({ onOpenConnection }: { onOpenConnection?(): void } = {}) {
  const t = useT()
  const [connectOpen, setConnectOpen] = useState(false)
  return (
    <>
      <p className="settings-lede">{t('models.lede')}</p>
      <ModelsProviders
        onOpenConnection={onOpenConnection}
        connectOpen={connectOpen}
        onConnectOpenChange={setConnectOpen}
      />
      <ModelsDirectory onConnect={() => setConnectOpen(true)} />
      <NewBotDefaultCard />
    </>
  )
}
