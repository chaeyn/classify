import { router } from 'expo-router';

export function openFresh(id: string): void {
  if (router.canDismiss()) router.dismissAll();
  else router.replace('/');
  router.push({ pathname: '/chat/[id]', params: { id } });
}
