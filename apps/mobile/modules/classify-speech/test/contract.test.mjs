import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  SPEECH_ERROR_CODES,
  SPEECH_EVENTS,
  SPEECH_METHODS,
  errorCodeOf,
  isClassifySpeechAvailable,
  isPermissionError,
  speechFailureKind,
} from '../src/contract.ts';

test('the module contract names the device, capture, and event API', () => {
  assert.deepEqual([...SPEECH_METHODS], [
    'available',
    'supportedLocales',
    'start',
    'stop',
    'cancel',
    'startCapture',
    'stopCapture',
  ]);
  assert.deepEqual([...SPEECH_EVENTS], ['onPartial', 'onAudio']);
  assert.equal(SPEECH_ERROR_CODES.permission, 'ERR_SPEECH_PERMISSION');
});

test('availability requires iOS and a native module that reports the engine available', () => {
  const available = { available: () => true, start: () => undefined };
  const unavailable = { available: () => false, start: () => undefined };
  assert.equal(isClassifySpeechAvailable('ios', available), true);
  assert.equal(isClassifySpeechAvailable('ios', unavailable), false);
  assert.equal(isClassifySpeechAvailable('ios', null), false);
  assert.equal(isClassifySpeechAvailable('android', available), false);
  assert.equal(isClassifySpeechAvailable('web', available), false);
});

test('errors distinguish a refused microphone from an engine that should fall back', () => {
  const permission = Object.assign(new Error('denied'), { code: SPEECH_ERROR_CODES.permission });
  assert.equal(errorCodeOf(permission), SPEECH_ERROR_CODES.permission);
  assert.equal(isPermissionError(permission), true);
  assert.equal(speechFailureKind(permission), 'permission');

  for (const code of [SPEECH_ERROR_CODES.locale, SPEECH_ERROR_CODES.asset]) {
    const error = Object.assign(new Error('missing'), { code });
    assert.equal(isPermissionError(error), false);
    assert.equal(speechFailureKind(error), 'device-fallback');
  }
  for (const code of [
    SPEECH_ERROR_CODES.unsupported,
    SPEECH_ERROR_CODES.failed,
  ]) {
    const error = Object.assign(new Error('failed'), { code });
    assert.equal(isPermissionError(error), false);
    assert.equal(speechFailureKind(error), 'fallback');
  }
  assert.equal(errorCodeOf(null), null);
  assert.equal(errorCodeOf('plain'), null);
  assert.equal(speechFailureKind(new Error('network')), 'fallback');
});

test('the native module registers the contract API and gates SpeechAnalyzer to iOS 26', () => {
  const swift = readFileSync(new URL('../ios/ClassifySpeechModule.swift', import.meta.url), 'utf8');
  assert.match(swift, /Name\("ClassifySpeech"\)/);
  assert.match(swift, /Events\("onPartial",\s*"onAudio"\)/);
  for (const method of SPEECH_METHODS) {
    assert.match(swift, new RegExp(`"${method}"`), method);
  }
  for (const code of Object.values(SPEECH_ERROR_CODES)) {
    assert.ok(swift.includes(code), code);
  }
  assert.match(swift, /AsyncFunction\("supportedLocales"\)/);
  const analyzer = readFileSync(new URL('../ios/ClassifySpeechAnalyzer.swift', import.meta.url), 'utf8');
  assert.match(analyzer, /@available\(iOS 26(?:\.0)?, \*\)/);
  assert.match(analyzer, /SpeechAnalyzer/);
  assert.match(analyzer, /SpeechTranscriber/);
  assert.match(analyzer, /SpeechTranscriber\.isAvailable/);
  assert.match(analyzer, /progressiveTranscription/);
  assert.match(analyzer, /supportedLocale\(equivalentTo:/);
  assert.match(analyzer, /AssetInventory\.status\(forModules:/);
  assert.match(analyzer, /prepareToAnalyze\(in:/);
  assert.match(analyzer, /identifier\(\.bcp47\)/);
  assert.match(analyzer, /Logger\(subsystem: "com\.chaeyn\.classify", category: "speech"\)/);
  assert.match(analyzer, /AVAudioEngine/);
  assert.match(analyzer, /AssetInventory/);
  const capture = readFileSync(new URL('../ios/ClassifySpeechCapture.swift', import.meta.url), 'utf8');
  assert.match(capture, /AVAudioEngine/);
  const audio = readFileSync(new URL('../ios/ClassifySpeechAudio.swift', import.meta.url), 'utf8');
  assert.match(audio, /16_000/);
  assert.match(audio, /pcmFormatInt16/);
  const podspec = readFileSync(new URL('../ios/ClassifySpeech.podspec', import.meta.url), 'utf8');
  assert.match(podspec, /:ios => '16\.4'/);
  const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
  assert.match(index, /requireOptionalNativeModule/);
  assert.match(index, /'ClassifySpeech'/);
});

test('app.json declares microphone and speech recognition usage strings without camera audio', () => {
  const appJson = JSON.parse(readFileSync(new URL('../../../app.json', import.meta.url), 'utf8'));
  const info = appJson.expo.ios.infoPlist;
  assert.match(info.NSMicrophoneUsageDescription, /Classify/);
  assert.match(info.NSSpeechRecognitionUsageDescription, /Classify/);
  assert.doesNotMatch(info.NSMicrophoneUsageDescription, /\bMaru\b/);
  assert.doesNotMatch(info.NSSpeechRecognitionUsageDescription, /\bMaru\b/);
  const camera = appJson.expo.plugins.find(
    (plugin) => Array.isArray(plugin) && plugin[0] === 'expo-camera',
  );
  assert.match(camera[1].microphonePermission, /Classify/);
  assert.doesNotMatch(camera[1].microphonePermission, /\bMaru\b/);
  assert.equal(camera[1].recordAudioAndroid, false);
});
