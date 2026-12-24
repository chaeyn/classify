import { useT } from '../i18n';
import { resolvePersonName } from './personName';
import { useServer, useServerFeature } from './server';

export function usePersonName(): string {
  const { t } = useT();
  const feature = useServerFeature('settings.get');
  const settings = useServer('settings.get', {});
  const personName = feature === 'ready' ? settings.data?.personName : null;
  return resolvePersonName(personName, t('person.you'));
}
