import { View } from 'react-native';
import { BotAvatar } from '../avatar/BotAvatar';
import { Text } from './Text';
import { useTheme } from './theme';
import type { Bot } from '../protocol';

const TILE = 52;
const CELL = 30;
const SINGLE = 40;
const OFFSET = (TILE - CELL) / 2;

type Spot = { left?: number; right?: number; top?: number; bottom?: number };

const SPOTS: Record<string, Spot> = {
  single: { left: OFFSET, top: OFFSET },
  'middle-left': { left: 0, top: OFFSET },
  'middle-right': { right: 0, top: OFFSET },
  'top-left': { left: 0, top: 0 },
  'top-center': { left: OFFSET, top: 0 },
  'top-right': { right: 0, top: 0 },
  'bottom-left': { left: 0, bottom: 0 },
  'bottom-right': { right: 0, bottom: 0 },
};

function spotsOf(count: number): readonly string[] {
  if (count === 2) return ['middle-left', 'middle-right'];
  if (count === 3) return ['top-center', 'bottom-left', 'bottom-right'];
  if (count === 4) return ['top-left', 'top-right', 'bottom-left', 'bottom-right'];
  return ['top-left', 'top-right', 'bottom-left'];
}

export function TeamAvatar({ bots }: { bots: readonly Bot[] }) {
  const t = useTheme();
  if (bots.length === 1) {
    return (
      <View style={{ width: TILE, height: TILE, alignItems: 'center', justifyContent: 'center' }}>
        <BotAvatar botId={bots[0].id} appearance={bots[0].appearance} size={SINGLE} />
      </View>
    );
  }
  if (bots.length === 0) return <View style={{ width: TILE, height: TILE }} />;
  const spots = spotsOf(bots.length);
  const shown = bots.length >= 5 ? bots.slice(0, 3) : bots;
  const overflow = bots.length - shown.length;
  return (
    <View style={{ width: TILE, height: TILE }}>
      {spots.map((spot, index) => {
        const member = shown[index];
        if (!member) return null;
        return (
          <View key={spot} style={[{ position: 'absolute' }, SPOTS[spot]]}>
            <BotAvatar botId={member.id} appearance={member.appearance} size={CELL} />
          </View>
        );
      })}
      {overflow > 0 ? (
        <View
          style={[
            styles.more,
            { backgroundColor: t.elevated, borderColor: t.border },
            SPOTS['bottom-right'],
          ]}
        >
          <Text variant="caption" weight="semibold" tone="secondary">
            +{overflow}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = {
  more: {
    position: 'absolute',
    width: CELL,
    height: CELL,
    borderRadius: CELL / 2,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
} as const;
