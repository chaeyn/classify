export function initials(name?: string): string {
  const word = name?.trim().split(/\s+/)[0];
  if (!word) return '나';
  const caps = word.match(/[A-Z]/g);
  if (caps && caps.length >= 2) return caps.slice(0, 2).join('');
  return word.slice(0, /^[a-z]/i.test(word) ? 2 : 1).toUpperCase();
}
