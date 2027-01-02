export type BadgeNotifications = {
  setBadgeCountAsync(count: number): Promise<unknown> | void;
};

export type BadgeInput = {
  count: number | null;
  enabled: boolean;
  granted: boolean;
};

export type BadgeSync = {
  update(input: BadgeInput): void;
  refresh(): void;
};

export function createBadgeSync(
  notifications: BadgeNotifications,
  supported = true,
): BadgeSync {
  let input: BadgeInput | null = null;

  const apply = (): void => {
    if (!supported || input === null || input.count === null || !input.granted) return;
    const value = input.enabled ? input.count : 0;
    try {
      const result = notifications.setBadgeCountAsync(value);
      if (result && typeof (result as Promise<unknown>).then === 'function') {
        (result as Promise<unknown>).catch(() => {});
      }
    } catch {
    }
  };

  return {
    update(next) {
      input = next;
      apply();
    },
    refresh() {
      apply();
    },
  };
}
