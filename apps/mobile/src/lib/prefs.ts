import * as SecureStore from 'expo-secure-store';
import { Appearance, Platform } from 'react-native';
import { useSyncExternalStore } from 'react';
import { legacyPrefKey } from './legacyPrefs';

async function readRawPref(key: string): Promise<string | null> {
  try {
    if (Platform.OS === 'web') return globalThis.localStorage?.getItem(key) ?? null;
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

export async function readPref(key: string): Promise<string | null> {
  const value = await readRawPref(key);
  if (value !== null) return value;
  const legacy = legacyPrefKey(key);
  if (legacy === null) return null;
  const old = await readRawPref(legacy);
  if (old !== null) await writePref(key, old);
  return old;
}

export async function writePref(key: string, value: string): Promise<void> {
  try {
    if (Platform.OS === 'web') globalThis.localStorage?.setItem(key, value);
    else await SecureStore.setItemAsync(key, value);
  } catch {}
}

export type ThemePreference = 'system' | 'light' | 'dark';
const THEME_KEY = 'classify.theme';
let theme: ThemePreference = 'system';
const listeners = new Set<() => void>();

function apply(next: ThemePreference) {
  theme = next;
  try {
    Appearance.setColorScheme(next === 'system' ? 'auto' : next);
  } catch {}
  for (const listener of listeners) listener();
}

export function setThemePreference(next: ThemePreference): void {
  apply(next);
  void writePref(THEME_KEY, next);
}

export async function loadThemePreference(): Promise<void> {
  const saved = await readPref(THEME_KEY);
  if (saved === 'light' || saved === 'dark' || saved === 'system') apply(saved);
}

export function useThemePreference(): ThemePreference {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => theme,
    () => theme,
  );
}
