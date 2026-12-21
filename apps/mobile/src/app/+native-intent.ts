import { isPairLink } from '../lib/pairLink';

export function redirectSystemPath({ path }: { path: string | null; initial: boolean }): string | null {
  if (!path) return null;
  if (isPairLink(path) || /^\/pair(?:[?#/]|$)/.test(path)) return null;
  return path;
}
