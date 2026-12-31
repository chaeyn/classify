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
  let delivered: boolean;
  if (decision.kind === 'address') {
    delivered = setPairSession({ kind: 'address', address: decision.address, code: decision.code, name: decision.name });
  } else if (decision.kind === 'key') {
    delivered = setPairSession({ kind: 'key', name: decision.name });
  } else {
    delivered = setPairSession({ kind: 'invalid' });
  }
  if (!delivered && options.navigate !== false) router.replace('/pair');
  return true;
}
