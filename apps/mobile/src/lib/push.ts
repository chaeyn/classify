import { PermissionStatus } from 'expo';
import * as Application from 'expo-application';
import Constants, { ExecutionEnvironment } from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import type { MethodName, Params } from '../protocol';
import { createBadgeSync } from './badge';
import { RequestError, type ClassifyClient } from './client';
import { DEMO } from './demo';
import { openFresh } from './nav';
import { readPref, writePref } from './prefs';

export const PUSH = !DEMO && Platform.OS === 'ios' && Constants.executionEnvironment !== ExecutionEnvironment.StoreClient;
export const PUSH_SETTINGS = PUSH || DEMO;

const badges = PUSH ? createBadgeSync(Notifications) : null;

export type PushState = { enabled: boolean; preview: boolean; permission: PermissionStatus };

const ENABLED_KEY = 'classify.notifications';
const PREVIEW_KEY = 'classify.notifications.preview';

let state: PushState = { enabled: true, preview: true, permission: PermissionStatus.UNDETERMINED };
const listeners = new Set<() => void>();

function update(patch: Partial<PushState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function usePush(): PushState {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => state,
  );
}

const loaded: Promise<void> = PUSH_SETTINGS
  ? Promise.all([readPref(ENABLED_KEY), readPref(PREVIEW_KEY)]).then(([enabled, preview]) =>
      update({ enabled: enabled !== 'off', preview: preview !== 'off' }),
    )
  : Promise.resolve();

let client: ClassifyClient | null = null;
let focus: { conversation: string } | null = null;
let active = AppState.currentState === 'active';
let sent: string | null = null;
let supported = true;

const viewing = (): string | null => (active && focus ? focus.conversation : null);

async function call<M extends Extract<MethodName, `push.${string}`>>(method: M, params: Params<M>): Promise<boolean> {
  const c = client;
  if (!c?.connected || !supported) return false;
  try {
    await c.request(method, params);
    return true;
  } catch (error) {
    if (error instanceof RequestError && error.code === 'unknown_method') supported = false;
    else if (__DEV__) console.warn(`classify: ${method} failed`, error);
    return false;
  }
}

function reportViewing(): void {
  const next = viewing();
  if (next === sent) return;
  sent = next;
  void call('push.viewing', { conversation: next });
}

async function allowed(): Promise<boolean> {
  let { status } = await Notifications.getPermissionsAsync();
  if (status === PermissionStatus.UNDETERMINED) ({ status } = await Notifications.requestPermissionsAsync());
  update({ permission: status });
  return status === PermissionStatus.GRANTED;
}

async function registration(): Promise<Params<'push.register'> | null> {
  try {
    const [token, aps] = await Promise.all([
      Notifications.getDevicePushTokenAsync(),
      Application.getIosPushNotificationServiceEnvironmentAsync(),
    ]);
    const topic = Application.applicationId;
    if (typeof token.data !== 'string' || !topic) return null;
    const sandbox = aps === 'development' || (aps === null && __DEV__);
    return { token: token.data, environment: sandbox ? 'sandbox' : 'production', topic, preview: state.preview };
  } catch (error) {
    if (__DEV__) console.warn('classify: no push token', error);
    return null;
  }
}

async function syncRegistration(): Promise<void> {
  await loaded;
  if (!state.enabled) {
    await call('push.unregister', {});
    return;
  }
  if (!(await allowed())) return;
  const params = await registration();
  if (params && state.enabled) await call('push.register', params);
}

async function refreshPermission(): Promise<void> {
  const { status } = await Notifications.getPermissionsAsync();
  const before = state.permission;
  update({ permission: status });
  if (status === PermissionStatus.GRANTED && before !== PermissionStatus.GRANTED && client?.connected) await syncRegistration();
}

export async function pushConnected(next: ClassifyClient): Promise<void> {
  if (!PUSH) return;
  client = next;
  supported = true;
  sent = viewing();
  badges?.refresh();
  if (await call('push.viewing', { conversation: sent })) await syncRegistration();
}

export async function unregisterPush(): Promise<void> {
  if (PUSH) await call('push.unregister', {});
}

export async function setNotifications(enabled: boolean): Promise<void> {
  await loaded;
  update({ enabled });
  await writePref(ENABLED_KEY, enabled ? 'on' : 'off');
  if (PUSH) await syncRegistration();
}

export async function setPreview(preview: boolean): Promise<void> {
  await loaded;
  update({ preview });
  await writePref(PREVIEW_KEY, preview ? 'on' : 'off');
  if (PUSH) await syncRegistration();
}

export function useViewing(conversation: string): void {
  useFocusEffect(
    useCallback(() => {
      if (!PUSH) return;
      const mine = { conversation };
      focus = mine;
      reportViewing();
      return () => {
        if (focus !== mine) return;
        focus = null;
        reportViewing();
      };
    }, [conversation]),
  );
}

function conversationOf(notification: Notifications.Notification): string | null {
  const { trigger } = notification.request;
  const value = trigger && 'type' in trigger && trigger.type === 'push' ? trigger.payload?.conversation : undefined;
  return typeof value === 'string' ? value : null;
}

let opened: string | null = null;

function open(response: Notifications.NotificationResponse | null): void {
  if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
  const { identifier } = response.notification.request;
  if (identifier === opened) return;
  opened = identifier;
  const conversation = conversationOf(response.notification);
  if (conversation) openFresh(conversation);
}

export function usePushTaps(ready: boolean): void {
  useEffect(() => {
    if (!PUSH || !ready) return;
    void Notifications.getLastNotificationResponseAsync().then(open);
    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    return () => subscription.remove();
  }, [ready]);
}

export function useBadge(count: number | null, connection: string | null = null): void {
  const { enabled, permission } = usePush();
  useEffect(() => {
    badges?.update({ count, enabled, granted: permission === PermissionStatus.GRANTED });
  }, [count, connection, enabled, permission]);
}

if (PUSH) {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const conversation = conversationOf(notification);
      const show = conversation === null || conversation !== viewing();
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: true };
    },
  });
  AppState.addEventListener('change', (next) => {
    active = next === 'active';
    reportViewing();
    if (active) {
      badges?.refresh();
      void refreshPermission();
    }
  });
  void refreshPermission();
}
