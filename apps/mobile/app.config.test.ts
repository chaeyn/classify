/// <reference types="node" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

type Resolved = {
  ios: { bundleIdentifier?: string };
  android: { package?: string };
  plugins?: unknown[];
};

const appJson = JSON.parse(readFileSync(new URL('./app.json', import.meta.url), 'utf8'));
const expo = appJson.expo;

async function resolveConfig(variant?: string): Promise<Resolved> {
  if (variant === undefined) delete process.env.APP_VARIANT;
  else process.env.APP_VARIANT = variant;
  const url = new URL('./app.config.ts', import.meta.url);
  url.searchParams.set('variant', variant ?? 'default');
  const { default: loadConfig } = (await import(url.href)) as {
    default: (ctx: { config: Record<string, unknown> }) => Resolved;
  };
  return loadConfig({ config: expo });
}

test('app.json sets the Classify identity, schemes, and permission copy', () => {
  assert.equal(expo.name, 'Classify');
  assert.equal(expo.slug, 'classify-mobile');
  assert.deepEqual(expo.scheme, ['classify', 'maru']);
  assert.equal(expo.ios.bundleIdentifier, 'com.chaeyn.classify');
  assert.equal(expo.android.package, 'com.chaeyn.classify');
  const imagePicker = expo.plugins.find(
    (plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-image-picker',
  );
  assert.ok(Array.isArray(imagePicker));
  const photosPermission = (imagePicker[1] as { photosPermission: string }).photosPermission;
  assert.match(photosPermission, /Classify/);
  assert.doesNotMatch(photosPermission, /\bMaru\b/);
});

test('app.config.ts resolves the release and development app ids', async () => {
  try {
    const release = await resolveConfig();
    assert.equal(release.ios.bundleIdentifier, 'com.chaeyn.classify');
    assert.equal(release.android.package, 'com.chaeyn.classify');

    const development = await resolveConfig('development');
    assert.equal(development.ios.bundleIdentifier, 'com.chaeyn.classify.dev');
    assert.equal(development.android.package, 'com.chaeyn.classify.dev');
  } finally {
    delete process.env.APP_VARIANT;
  }
});

test('app.config.ts registers the iOS AppDelegate fix plugin', async () => {
  const release = await resolveConfig();
  assert.ok(release.plugins?.includes('./plugins/with-ios-app-delegate-fix'));
  assert.ok(release.plugins?.includes('expo-router'));
});
