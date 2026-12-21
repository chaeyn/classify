import { router } from 'expo-router';
import { Alert } from 'react-native';
import { t } from '../i18n';
import { decidePairLink } from './pairLink';
import { setPairSession } from './pairSession';
import { isPaired } from './store';

export function handlePairLink(raw: string, options: { navigate?: boolean } = {}): boolean {
  const decision = decidePairLink(raw, isPaired());
  if (decision.kind === 'ignore') return false;
  if (decision.kind === 'paired') {
    Alert.alert(t('pair.alreadyPaired.title'), t('pair.alreadyPaired.body'));
    return true;
  }
  if (decision.kind === 'address') {
    setPairSession({ kind: 'address', address: decision.address, code: decision.code, name: decision.name });
  } else if (decision.kind === 'key') {
    setPairSession({ kind: 'key', name: decision.name });
  } else {
    setPairSession({ kind: 'invalid' });
  }
  if (options.navigate !== false) router.replace('/pair');
  return true;
}
