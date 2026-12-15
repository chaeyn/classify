import { useEffect, useRef, useState, type ComponentType } from 'react'
import { t } from '../i18n'
import { showToast } from './toasts'

export function useDialogModule<P>(
  request: object | null,
  load: () => Promise<ComponentType<P>>,
): ComponentType<P> | null {
  const [component, setComponent] = useState<ComponentType<P> | null>(null)
  const pending = useRef<object | null>(null)
  useEffect(() => {
    if (!request || component || pending.current === request) return
    pending.current = request
    void load().then(
      (loaded) => {
        if (pending.current === request) pending.current = null
        setComponent(() => loaded)
      },
      () => {
        if (pending.current !== request) return
        pending.current = null
        showToast(t('common.openFailed'), undefined, { tone: 'error' })
      },
    )
  }, [request, component, load])
  return request ? component : null
}
