import type { ExpoConfig } from 'expo/config';
import { withAppDelegate } from 'expo/config-plugins';

const LEGACY_SOURCE_URL_OVERRIDE =
  /^\s*(?:(?:public|open|internal|fileprivate|private)\s+)?override\s+func\s+sourceURL\s*\(\s*for\s+bridge\s*:\s*RCTBridge\s*\)\s*->\s*URL\?\s*\{/;

function braceDelta(line: string): number {
  let depth = 0;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (character === '/' && line[index + 1] === '/') break;
    if (character === '"') {
      index += 1;
      while (index < line.length && line[index] !== '"') {
        if (line[index] === '\\') index += 1;
        index += 1;
      }
      continue;
    }
    if (character === '{') depth += 1;
    else if (character === '}') depth -= 1;
  }
  return depth;
}

export function removeLegacySourceURLOverride(contents: string): string {
  const lines = contents.split('\n');
  const start = lines.findIndex((line) => LEGACY_SOURCE_URL_OVERRIDE.test(line));
  if (start === -1) return contents;
  let depth = 0;
  let end = -1;
  for (let index = start; index < lines.length; index += 1) {
    depth += braceDelta(lines[index]);
    if (depth === 0) {
      end = index;
      break;
    }
  }
  if (end === -1) {
    throw new Error('Unterminated sourceURL(for bridge:) override in AppDelegate.swift');
  }
  lines.splice(start, end - start + 1);
  if (
    start > 0 &&
    lines[start - 1].trim() === '' &&
    start < lines.length &&
    lines[start].trim() === ''
  ) {
    lines.splice(start, 1);
  }
  return lines.join('\n');
}

export default function withIosAppDelegateFix(config: ExpoConfig): ExpoConfig {
  return withAppDelegate(config, (config) => {
    if (config.modResults.language === 'swift') {
      config.modResults.contents = removeLegacySourceURLOverride(config.modResults.contents);
    }
    return config;
  });
}
