import type { Appearance } from '../protocol';
import { AVATAR_SHAPES } from './shapes';

export const AVATAR_IDS = ['ball', 'cloud', 'square', 'star', 'cluster', 'bean', 'flower', 'teardrop', 'capsule', 'pick', 'gem', 'splat'] as const;
export type AvatarId = (typeof AVATAR_IDS)[number];

const LEGACY_AVATAR_IDS: Readonly<Record<string, AvatarId>> = {
  plain: 'ball', spects: 'square', sprout: 'cluster', beanie: 'cloud', bow: 'capsule', antenna: 'splat',
  spark: 'star', phones: 'cloud', lens: 'ball', cone: 'pick', leaf: 'teardrop', blush: 'bean',
  ribbon: 'capsule', crown: 'gem', moon: 'bean',
};

const LEGACY_AVATAR_BODIES = ['#3B82F6', '#8B5CF6', '#059669', '#CC6A08', '#DB2777', '#0D9488', '#A16207', '#64748B', '#5A940C', '#EF4444'];

export type AvatarColor = { slot: number; body: string; eye: string; lightEyes: boolean };

function color(slot: number, body: string, lightEyes = false): AvatarColor {
  const channel = (offset: number) =>
    Math.round(parseInt(body.slice(offset, offset + 2), 16) * 0.45).toString(16).padStart(2, '0');
  return { slot, body, lightEyes, eye: lightEyes ? '#F4F3F7' : `#${channel(1)}${channel(3)}${channel(5)}`.toUpperCase() };
}

const SKY_BLUE = color(1, '#66CDF9');
export const AVATAR_COLORS: readonly AvatarColor[] = [
  SKY_BLUE, color(5, '#FEB4D3'), color(2, '#C7A7F5'), color(10, '#F54F50'), color(4, '#FEE176'),
  color(8, '#DADBEA'), color(7, '#353438', true), color(3, '#9AF6BE'), color(11, '#EE7C37'),
];

export function avatarColor(slot: number): AvatarColor {
  const display = slot === 6 || slot === 9 ? 3 : slot;
  return AVATAR_COLORS.find((c) => c.slot === display) ?? SKY_BLUE;
}

function colorSlotOf(hex: string | undefined): number | undefined {
  const upper = hex?.toUpperCase();
  const current = AVATAR_COLORS.find((c) => c.body === upper);
  if (current) return current.slot;
  const legacy = LEGACY_AVATAR_BODIES.indexOf(upper ?? '');
  return legacy < 0 ? undefined : avatarColor(legacy + 1).slot;
}

function slotOf(id: string, count: number): number {
  let hash = 0;
  for (const ch of id) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
  return (hash % count) + 1;
}

function parseAvatarId(value: string | undefined): AvatarId | undefined {
  if (!value) return undefined;
  if ((AVATAR_IDS as readonly string[]).includes(value)) return value as AvatarId;
  return LEGACY_AVATAR_IDS[value];
}

export type ResolvedAvatar = { id: AvatarId; color: AvatarColor };

export function resolveAvatar(botId: string, appearance: Appearance | undefined): ResolvedAvatar {
  const id = parseAvatarId(appearance?.avatar) ?? AVATAR_IDS[slotOf(botId, AVATAR_IDS.length) - 1] ?? 'ball';
  const slot = colorSlotOf(appearance?.color) ?? avatarColor(slotOf(`color:${botId}`, LEGACY_AVATAR_BODIES.length)).slot;
  return { id, color: avatarColor(slot) };
}

export { AVATAR_SHAPES };
