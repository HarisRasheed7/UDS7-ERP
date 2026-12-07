'use strict';

/**
 * Queue Transport Adapter port (`docs/04-TECH-STACK.md` Sec 22 & `ADR-017`).
 * PostgreSQL remains authoritative (`background_jobs` with FORCE RLS & SKIP LOCKED).
 * When an external broker adapter (e.g., Redis/BullMQ) is configured in production deployment,
 * it receives enqueue wakeups without acting as sole source of truth.
 */
function createQueueAdapterRegistry({ externalAdapter = null } = {}) {
  const hasExternal = Boolean(externalAdapter && typeof externalAdapter.enqueue === 'function');

  return {
    mode: hasExternal ? externalAdapter.name || 'EXTERNAL_WITH_PG_LEDGER' : 'POSTGRES_DURABLE',
    isExternalConfigured: hasExternal,

    async notifyEnqueued(jobEnvelope) {
      if (!hasExternal) {
        return {
          transport: 'POSTGRES_DURABLE',
          dispatchedExternal: false,
          jobId: jobEnvelope.id
        };
      }

      try {
        const res = await externalAdapter.enqueue(jobEnvelope);
        return {
          transport: externalAdapter.name || 'EXTERNAL',
          dispatchedExternal: true,
          externalJobId: res?.externalJobId || null,
          jobId: jobEnvelope.id
        };
      } catch (err) {
        // Authoritative PG job row is already committed safely; external notify failure must not abort enqueue
        return {
          transport: 'POSTGRES_DURABLE_FALLBACK',
          dispatchedExternal: false,
          warning: err?.message || 'External queue notification degraded to PostgreSQL polling'
        };
      }
    }
  };
}

module.exports = { createQueueAdapterRegistry };
