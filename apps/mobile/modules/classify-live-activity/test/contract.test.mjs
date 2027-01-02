import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  LIVE_ACTIVITY_METHODS,
  LIVE_ACTIVITY_MODULE_NAME,
  LIVE_ACTIVITY_SNAPSHOT_KEYS,
  isLiveActivityAvailable,
} from '../src/contract.ts';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const sorted = (values) => [...values].sort();

test('the module contract names the ActivityKit lifecycle API', () => {
  assert.equal(LIVE_ACTIVITY_MODULE_NAME, 'ClassifyLiveActivity');
  assert.deepEqual([...LIVE_ACTIVITY_METHODS], ['available', 'start', 'update', 'end']);
  assert.deepEqual(sorted(LIVE_ACTIVITY_SNAPSHOT_KEYS), [
    'active',
    'blocked',
    'needsInput',
    'queued',
    'running',
    'staleAt',
    'updatedAt',
    'waiting',
  ]);
});

test('availability requires iOS outside Expo Go with an enabled ActivityKit module', () => {
  const enabled = {
    available: () => true,
    start: async () => {},
    update: async () => {},
    end: async () => {},
  };
  const disabled = { ...enabled, available: () => false };
  const partial = { available: () => true };
  const throwing = {
    ...enabled,
    available: () => {
      throw new Error('ActivityKit unavailable');
    },
  };
  assert.equal(isLiveActivityAvailable('ios', 'storeClient', enabled), false);
  assert.equal(isLiveActivityAvailable('ios', 'bare', enabled), true);
  assert.equal(isLiveActivityAvailable('ios', undefined, enabled), true);
  assert.equal(isLiveActivityAvailable('ios', 'bare', disabled), false);
  assert.equal(isLiveActivityAvailable('ios', 'bare', null), false);
  assert.equal(isLiveActivityAvailable('ios', 'bare', partial), false);
  assert.equal(isLiveActivityAvailable('android', 'bare', enabled), false);
  assert.equal(isLiveActivityAvailable('web', 'bare', enabled), false);
  assert.equal(isLiveActivityAvailable('ios', 'bare', throwing), false);
});

test('the native module records only aggregate counts and timestamps', () => {
  const swift = read('../ios/ClassifyLiveActivityModule.swift');
  assert.match(swift, /Name\("ClassifyLiveActivity"\)/);
  for (const method of LIVE_ACTIVITY_METHODS) {
    assert.match(swift, new RegExp(`"${method}"`), method);
  }
  assert.match(swift, /#available\(iOS 16\.1, \*\)/);
  assert.doesNotMatch(swift, /#available\(iOS 16\.2/);
  assert.doesNotMatch(swift, /\bcontentState:/);
  assert.doesNotMatch(swift, /request\([\s\S]*?contentState:[\s\S]*?dismissalPolicy:/);
  assert.match(
    swift,
    /\.request\(\s*attributes: ClassifyLiveActivityAttributes\(\),\s*content: next,\s*pushType: nil\s*\)/,
  );
  assert.match(swift, /ActivityAuthorizationInfo\(\)\.areActivitiesEnabled/);
  assert.match(swift, /ActivityContent\(state: state, staleDate: staleDate\(snapshot\)\)/);
  assert.match(swift, /\.update\(next\)/);
  assert.match(swift, /\.end\(nil, dismissalPolicy: \.immediate\)/);

  const record = /struct LiveActivitySnapshotRecord: Record \{([\s\S]*?)\n\}/.exec(swift);
  assert.ok(record, 'LiveActivitySnapshotRecord is missing');
  const recordFields = [...record[1].matchAll(/@Field var (\w+)/g)].map((match) => match[1]);
  assert.deepEqual(sorted(recordFields), sorted(LIVE_ACTIVITY_SNAPSHOT_KEYS));

  const attributes = read('../ios/ClassifyLiveActivityAttributes.swift');
  assert.match(attributes, /@available\(iOS 16\.1, \*\)/);
  assert.match(attributes, /struct ClassifyLiveActivityAttributes: ActivityAttributes/);
  const content = /struct ContentState: Codable, Hashable \{([\s\S]*?)\n  \}/.exec(attributes);
  assert.ok(content, 'ContentState is missing');
  const contentFields = [...content[1].matchAll(/var (\w+):/g)].map((match) => match[1]);
  assert.deepEqual(
    sorted(contentFields),
    sorted(LIVE_ACTIVITY_SNAPSHOT_KEYS.filter((key) => key !== 'staleAt')),
  );
});

test('the widget extension renders generic status text only', () => {
  const widget = read('../widget/ClassifyLiveActivityWidget.swift');
  assert.match(widget, /ActivityConfiguration\(for: ClassifyLiveActivityAttributes\.self\)/);
  assert.match(widget, /@available\(iOS 16\.2, \*\)/);
  assert.match(widget, /#available\(iOS 16\.2, \*\)/);
  assert.match(widget, /context\.isStale/);
  assert.match(widget, /DynamicIsland\s*\{/);
  assert.match(widget, /DynamicIslandExpandedRegion/);
  assert.match(widget, /compactLeading:/);
  assert.match(widget, /compactTrailing:/);
  assert.match(widget, /minimal:/);
  assert.match(widget, /activeSummary\(state\.active\)/);
  assert.match(widget, /StatusCountsView\(state: state\)/);
  for (const field of [
    'title',
    'prompt',
    'progress',
    'command',
    'folder',
    'links',
    'transcript',
    'conversation',
    'bot',
    'botName',
    'conversationId',
    'address',
    'folderPath',
  ]) {
    assert.doesNotMatch(widget, new RegExp(`\\.${field}\\b`), field);
  }
});

test('the widget plist declares an executable extension bundle', () => {
  const plist = read('../widget/Info.plist');
  assert.match(plist, /<key>CFBundleExecutable<\/key>\s*<string>\$\(EXECUTABLE_NAME\)<\/string>/);
  assert.match(plist, /<key>CFBundlePackageType<\/key>\s*<string>XPC!<\/string>/);
  assert.match(plist, /<key>CFBundleIdentifier<\/key>\s*<string>\$\(PRODUCT_BUNDLE_IDENTIFIER\)<\/string>/);
  assert.match(plist, /<key>NSExtensionPointIdentifier<\/key>\s*<string>com\.apple\.widgetkit-extension<\/string>/);
});

test('the widget plist declares a WidgetKit extension and the app allows Live Activities', () => {
  const plist = read('../widget/Info.plist');
  assert.match(plist, /<key>NSExtensionPointIdentifier<\/key>\s*<string>com\.apple\.widgetkit-extension<\/string>/);
  const appJson = JSON.parse(read('../../../app.json'));
  assert.equal(appJson.expo.ios.infoPlist.NSSupportsLiveActivities, true);
  assert.ok(appJson.expo.plugins.includes('./plugins/withLiveActivity'));
  const plugin = read('../../../plugins/withLiveActivity.js');
  assert.match(plugin, /NSSupportsLiveActivities/);
  assert.match(plugin, /addTarget\(TARGET_NAME, 'app_extension'/);
  assert.match(plugin, /PRODUCT_BUNDLE_IDENTIFIER/);
  assert.match(plugin, /\.liveactivity/);
  assert.match(plugin, /PBXSourcesBuildPhase/);
  assert.match(plugin, /modules', 'classify-live-activity'/);
  assert.match(plugin, /IPHONEOS_DEPLOYMENT_TARGET/);
});

test('the podspec and JS entry point follow the local module layout', () => {
  const podspec = read('../ios/ClassifyLiveActivity.podspec');
  assert.match(podspec, /:ios => '16\.4'/);
  assert.match(podspec, /s\.frameworks\s*=\s*'ActivityKit', 'SwiftUI'/);
  assert.match(podspec, /s\.source_files\s*=\s*'\*\.\{h,m,swift\}'/);
  const index = read('../src/index.ts');
  assert.match(index, /requireOptionalNativeModule/);
  assert.match(index, /'ClassifyLiveActivity'/);
  const config = JSON.parse(read('../expo-module.config.json'));
  assert.deepEqual(config.apple.modules, ['ClassifyLiveActivityModule']);
});
