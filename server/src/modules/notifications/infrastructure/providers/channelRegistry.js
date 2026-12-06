'use strict';

const crypto = require('crypto');

/**
 * Pluggable channel provider abstraction (`IN_APP`, `EMAIL`, `PUSH`, `SMS`, `WEBHOOK`).
 * External channels (`EMAIL`, `PUSH`, `SMS`, `WEBHOOK`) are marked configured/supported
 * ONLY when an explicit transport/adapter is provided or configured; unconfigured external
 * channels record `SKIPPED_UNCONFIGURED` cleanly without failing workflows.
 */
function createNotificationChannelRegistry(options = {}) {
  const customProviders = options.providers || {};

  function getProvider(channel) {
    const ch = String(channel || 'IN_APP').toUpperCase();
    if (customProviders[ch]) {
      return customProviders[ch];
    }

    if (ch === 'IN_APP') {
      return {
        name: 'erp_in_app',
        isConfigured: () => true,
        async send({ notificationId, recipientId }) {
          return {
            status: 'DELIVERED',
            provider: 'erp_in_app',
            providerMessageId: `inapp_${notificationId.slice(0, 8)}_${recipientId.slice(0, 8)}`
          };
        }
      };
    }

    // External channels return unconfigured unless explicitly configured at deployment/runtime
    return {
      name: `${ch.toLowerCase()}_unconfigured`,
      isConfigured: () => false,
      async send() {
        return {
          status: 'SKIPPED_UNCONFIGURED',
          provider: `${ch.toLowerCase()}_unconfigured`,
          providerMessageId: null,
          reason: `External channel ${ch} is not configured in this environment.`
        };
      }
    };
  }

  async function deliverViaChannel(channel, payload) {
    const provider = getProvider(channel);
    if (!provider || (typeof provider.isConfigured === 'function' && !provider.isConfigured())) {
      return {
        status: 'SKIPPED_UNCONFIGURED',
        provider: provider?.name || `${String(channel).toLowerCase()}_unconfigured`,
        providerMessageId: null,
        reason: `Channel ${channel} is not configured or supported.`
      };
    }

    const res = await provider.send(payload);
    return {
      status: res?.status || 'SENT',
      provider: res?.provider || provider.name || channel.toLowerCase(),
      providerMessageId: res?.providerMessageId || `msg_${crypto.randomUUID().slice(0, 12)}`
    };
  }

  return {
    getProvider,
    deliverViaChannel
  };
}

module.exports = {
  createNotificationChannelRegistry
};
