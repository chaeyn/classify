import { memo, useId } from 'react';
import Svg, { ClipPath, Defs, Ellipse, G, Circle, LinearGradient, Path, RadialGradient, Stop } from 'react-native-svg';
import type { Appearance } from '../protocol';
import { AVATAR_SHAPES, resolveAvatar } from './appearance';

function shade(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(amount >= 0 ? c + (255 - c) * amount : c * (1 + amount));
  const r = mix((n >> 16) & 255), g = mix((n >> 8) & 255), b = mix(n & 255);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1)}`;
}

export const BotAvatar = memo(function BotAvatar({
  botId,
  appearance,
  size,
}: {
  botId: string;
  appearance?: Appearance;
  size: number;
}) {
  const { id, color } = resolveAvatar(botId, appearance);
  const shape = AVATAR_SHAPES[id];
  const surface = color.body;
  const lower = shade(surface, -0.18);
  const reflection = shade(surface, 0.22);
  const k = useId().replace(/[^A-Za-z0-9_-]/g, '');
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Defs>
        <ClipPath id={`s${k}`}>
          <Path d={shape.body} />
        </ClipPath>
        <RadialGradient id={`b${k}`} cx="49%" cy="41%" r="72%" fx="48%" fy="29%">
          <Stop offset="0" stopColor={reflection} />
          <Stop offset="0.46" stopColor={shade(surface, 0.08)} />
          <Stop offset="0.68" stopColor={surface} />
          <Stop offset="1" stopColor={lower} />
        </RadialGradient>
        <RadialGradient id={`g${k}`} cx="35%" cy="22%" r="25%">
          <Stop offset="0" stopColor="#fff" stopOpacity={0.56} />
          <Stop offset="0.27" stopColor="#fff" stopOpacity={0.3} />
          <Stop offset="0.61" stopColor="#fff" stopOpacity={0.09} />
          <Stop offset="1" stopColor="#fff" stopOpacity={0} />
        </RadialGradient>
        <LinearGradient id={`r${k}`} x1="0.16" x2="0.86" y1="0" y2="1">
          <Stop offset="0" stopColor="#fff" stopOpacity={0.46} />
          <Stop offset="0.44" stopColor="#fff" stopOpacity={0} />
          <Stop offset="1" stopColor={reflection} stopOpacity={0.24} />
        </LinearGradient>
        <RadialGradient id={`e${k}`} cx="62%" cy="21%" r="85%">
          <Stop offset="0" stopColor={color.lightEyes ? color.eye : '#79543a'} />
          <Stop offset="0.42" stopColor={color.lightEyes ? '#F0EEF5' : '#473023'} />
          <Stop offset="1" stopColor={color.lightEyes ? '#C6C3D0' : '#30221b'} />
        </RadialGradient>
      </Defs>
      <Path d={shape.body} fill={`url(#b${k})`} />
      <Path d={shape.body} fill={`url(#g${k})`} stroke={`url(#r${k})`} strokeWidth={0.7} />
      <G clipPath={`url(#s${k})`}>
        {shape.eyes.map(({ cx, cy, rx, ry }) => {
          const side = cx < 50 ? -1 : 1;
          return (
            <Path
              key={`c${cx}`}
              d="M -4 1.6 l 3 -3.4 M 1.5 1.6 l 3 -3.4"
              transform={`translate(${cx + side * rx * 3.25} ${cy + ry * 1.68})`}
              fill="none"
              stroke="#fff6ed"
              strokeLinecap="round"
              strokeWidth={2.55}
            />
          );
        })}
        {shape.eyes.map(({ cx, cy, rx, ry }) => (
          <G key={`e${cx}`} transform={`translate(${cx} ${cy + 1}) rotate(14)`}>
            <Ellipse rx={rx * 1.34} ry={ry * 1.46} fill={`url(#e${k})`} />
            <Circle cx={rx * 0.54} cy={-ry * 0.83} r={rx * 0.45} fill="#fff" />
          </G>
        ))}
      </G>
    </Svg>
  );
});
