'use strict';

/**
 * Pluggable Search Adapter port (`docs/03-ARCHITECTURE.md` Sec 21 & `ADR-018`).
 * PostgreSQL (`tsvector` + `pg_trgm` with FORCE RLS) remains authoritative;
 * optional dedicated search engines receive sync/purge notifications cleanly when configured.
 */
function createSearchAdapterRegistry({ externalAdapter = null } = {}) {
  const hasExternal = Boolean(
    externalAdapter &&
    typeof externalAdapter.upsertDocument === 'function' &&
    typeof externalAdapter.deleteDocument === 'function'
  );

  return {
    mode: hasExternal ? externalAdapter.name || 'EXTERNAL_WITH_PG_FALLBACK' : 'POSTGRES_PGTRGM_FTS',
    isExternalConfigured: hasExternal,

    async notifyUpsert(projection) {
      if (!hasExternal) {
        return { syncedExternal: false, mode: 'POSTGRES_PGTRGM_FTS' };
      }
      try {
        await externalAdapter.upsertDocument(projection);
        return { syncedExternal: true, mode: externalAdapter.name || 'EXTERNAL' };
      } catch (err) {
        return {
          syncedExternal: false,
          mode: 'POSTGRES_PGTRGM_FTS_FALLBACK',
          warning: err?.message || 'External search adapter upsert degraded gracefully'
        };
      }
    },

    async notifyDelete(organizationId, entityType, entityId) {
      if (!hasExternal) {
        return { syncedExternal: false, mode: 'POSTGRES_PGTRGM_FTS' };
      }
      try {
        await externalAdapter.deleteDocument({ organizationId, entityType, entityId });
        return { syncedExternal: true, mode: externalAdapter.name || 'EXTERNAL' };
      } catch (err) {
        return {
          syncedExternal: false,
          mode: 'POSTGRES_PGTRGM_FTS_FALLBACK',
          warning: err?.message || 'External search adapter delete degraded gracefully'
        };
      }
    }
  };
}

module.exports = { createSearchAdapterRegistry };
