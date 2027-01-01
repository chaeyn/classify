/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createBadgeSync, type BadgeNotifications } from './badge.ts';

class FakeNotifications implements BadgeNotifications {
  readonly calls: number[] = [];

  setBadgeCountAsync(count: number): Promise<boolean> {
    this.calls.push(count);
    return Promise.resolve(true);
  }
}

test('applies the badge on resume even when the count is unchanged', () => {
  const notifications = new FakeNotifications();
  const sync = createBadgeSync(notifications);
  sync.update({ count: 4, enabled: true, granted: true });
  sync.refresh();
  assert.deepEqual(notifications.calls, [4, 4]);
});

test('re-applies the same count after a reconnect', () => {
  const notifications = new FakeNotifications();
  const sync = createBadgeSync(notifications);
  sync.update({ count: 5, enabled: true, granted: true });
  sync.update({ count: null, enabled: true, granted: true });
  sync.refresh();
  sync.update({ count: 5, enabled: true, granted: true });
  sync.refresh();
  assert.deepEqual(notifications.calls, [5, 5, 5]);
});

test('resets the badge to 0 on resume and when notifications are off', () => {
  const notifications = new FakeNotifications();
  const sync = createBadgeSync(notifications);
  sync.update({ count: 0, enabled: true, granted: true });
  sync.refresh();
  sync.refresh();
  sync.update({ count: 3, enabled: false, granted: true });
  sync.refresh();
  assert.deepEqual(notifications.calls, [0, 0, 0, 0, 0]);
});

test('stays off without support, without permission, or with no count', () => {
  const unsupported = new FakeNotifications();
  const off = createBadgeSync(unsupported, false);
  off.update({ count: 3, enabled: true, granted: true });
  off.refresh();
  assert.deepEqual(unsupported.calls, []);

  const notifications = new FakeNotifications();
  const sync = createBadgeSync(notifications);
  sync.update({ count: 3, enabled: true, granted: false });
  sync.refresh();
  sync.update({ count: null, enabled: true, granted: true });
  sync.refresh();
  assert.deepEqual(notifications.calls, []);
  sync.update({ count: 3, enabled: true, granted: true });
  assert.deepEqual(notifications.calls, [3]);
});
