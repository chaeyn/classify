export const CREDENTIAL_NAME = "maru-sealing-key";

export const CREDENTIALS_DIRECTORY_ENV = "CREDENTIALS_DIRECTORY";

export const KEYCHAIN_ACCOUNT = "maru";

export const SECRETS_FILENAME = "secrets.enc";

export function hookSecretId(hookId: string): string {
  return `hook:${hookId}`;
}

const NOTION_SECRET_PREFIX = "import:notion:";

export function notionSecretId(label: string): string {
  return `${NOTION_SECRET_PREFIX}${label}`;
}

export function isNotionSecretId(id: string): boolean {
  if (!id.startsWith(NOTION_SECRET_PREFIX)) return false;
  const label = id.slice(NOTION_SECRET_PREFIX.length);
  if (label.length < 1 || label.length > 200) return false;
  return !label.includes("\0") && !label.includes("\n") && !label.includes("\r");
}
