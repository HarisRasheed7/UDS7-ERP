'use strict';

/**
 * In-process per-tenant/per-user SSE connection broker emitting real-time badge updates
 * cleanly across active dashboard sessions without polluting global tenant state.
 */
class NotificationStreamBroker {
  constructor() {
    this.subscribers = new Map();
  }

  _key(organizationId, userId) {
    return `${organizationId}:${userId}`;
  }

  subscribe(organizationId, userId, listener) {
    const key = this._key(organizationId, userId);
    if (!this.subscribers.has(key)) {
      this.subscribers.set(key, new Set());
    }
    this.subscribers.get(key).add(listener);

    return () => {
      const set = this.subscribers.get(key);
      if (!set) return;
      set.delete(listener);
      if (set.size === 0) {
        this.subscribers.delete(key);
      }
    };
  }

  publishToUser(organizationId, userId, eventName, payload = {}) {
    const key = this._key(organizationId, userId);
    const set = this.subscribers.get(key);
    if (!set || set.size === 0) return 0;

    let delivered = 0;
    for (const listener of set) {
      try {
        listener(eventName, payload);
        delivered += 1;
      } catch {
        // Ignore disconnected listeners
      }
    }
    return delivered;
  }
}

module.exports = { NotificationStreamBroker };
