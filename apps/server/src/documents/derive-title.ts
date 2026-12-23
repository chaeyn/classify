import { nfc } from "@chaeyn/classify-protocol";

export function deriveTitle(title: string): string {
  const split = /[\r\n]/.exec(title);
  const line = split === null ? title : title.slice(0, split.index);
  return nfc(line);
}
