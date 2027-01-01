/// <reference types="node" />
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

type Resolved = {
  ios: { bundleIdentifier?: string };
  android: { package?: string };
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
  const camera = expo.plugins.find(
    (plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-camera',
  );
  assert.ok(Array.isArray(camera));
  const cameraOptions = camera[1] as {
    cameraPermission: string;
    microphonePermission: string;
    recordAudioAndroid: boolean;
  };
  assert.match(cameraOptions.cameraPermission, /Classify/);
  assert.doesNotMatch(cameraOptions.cameraPermission, /\bMaru\b/);
  assert.equal(
    cameraOptions.microphonePermission,
    'Classify uses your microphone to turn your speech into a message.',
  );
  assert.equal(cameraOptions.recordAudioAndroid, false);
  assert.match(expo.ios.infoPlist.NSMicrophoneUsageDescription, /Classify/);
  assert.match(expo.ios.infoPlist.NSSpeechRecognitionUsageDescription, /Classify/);
  assert.doesNotMatch(expo.ios.infoPlist.NSMicrophoneUsageDescription, /\bMaru\b/);
  assert.doesNotMatch(expo.ios.infoPlist.NSSpeechRecognitionUsageDescription, /\bMaru\b/);
  assert.equal(expo.ios.infoPlist.NSSupportsLiveActivities, true);
  assert.ok(expo.plugins.includes('./plugins/withLiveActivity'));
  const imagePicker = expo.plugins.find(
    (plugin: unknown) => Array.isArray(plugin) && plugin[0] === 'expo-image-picker',
  );
  assert.ok(Array.isArray(imagePicker));
  const imagePickerOptions = imagePicker[1] as {
    photosPermission: string;
    microphonePermission: string;
  };
  const photosPermission = imagePickerOptions.photosPermission;
  assert.match(photosPermission, /Classify/);
  assert.doesNotMatch(photosPermission, /\bMaru\b/);
  assert.equal(
    imagePickerOptions.microphonePermission,
    'Classify uses your microphone to turn your speech into a message.',
  );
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
