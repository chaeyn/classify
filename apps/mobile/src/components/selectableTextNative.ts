import type { ComponentType } from 'react';
import type { MaruSelectableTextProps } from './selectableTextContract';

// Once modules/maru-selectable-text lands, re-export it here:
// export { default as MaruSelectableText, selectableTextAvailable } from '../../modules/maru-selectable-text';
export const selectableTextAvailable = false;
export const MaruSelectableText: ComponentType<MaruSelectableTextProps> | null = null;
