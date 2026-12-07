'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import shared from '@platform/shared';
import {
  Button,
  DataTable,
  EmptyState,
  FilterBar,
  FormField,
  PermissionGate,
  RouteAccessGuard,
  SelectInput,
  StatusBadge,
  TextInput,
  ValidationSummary
} from '../../components';
import { useNotifications } from '../../hooks/useNotifications';
import { useOrganization } from '../../hooks/useOrganization';
import { ListWorkspaceTemplate } from '../../layouts';
import { searchService } from '../../services';
import styles from '../workspace.module.css';
import searchStyles from './search.module.css';

const { PERMISSIONS, SEARCH_ENTITY_TYPES } = shared;

function toneForStatus(status) {
  switch (String(status || '').toUpperCase()) {
    case 'ACTIVE':
    case 'SUCCEEDED':
    case 'COMPLETED':
      return 'success';
    case 'FAILED':
    case 'QUARANTINED':
      return 'danger';
    case 'ARCHIVED':
    case 'INACTIVE':
      return 'warning';
    default:
      return 'neutral';
  }
}

function UniversalSearchBody() {
  const router = useRouter();
  const { activeOrganizationId } = useOrganization();
  const notify = useNotifications();

  const [activeTab, setActiveTab] = useState('search');
  const [queryText, setQueryText] = useState('');
  const [entityTypeFilter, setEntityTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('');

  const [results, setResults] = useState([]);
  const [facets, setFacets] = useState({ byEntityType: {}, byStatus: {} });
  const [totalResults, setTotalResults] = useState(0);
  const [transportMode, setTransportMode] = useState('POSTGRES_PGTRGM_FTS');

  const [favorites, setFavorites] = useState([]);
  const [recents, setRecents] = useState([]);
  const [checkpoint, setCheckpoint] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const loadDiscovery = useCallback(async () => {
    if (!activeOrganizationId) return;
    setLoading(true);
    setError(null);
    try {
      const [searchRes, favRes, recRes, idxRes] = await Promise.allSettled([
        searchService.globalSearch({
          q: queryText.trim(),
          entityType: entityTypeFilter || undefined,
          status: statusFilter || undefined,
          category: categoryFilter.trim() || undefined,
          pageSize: 50
        }),
        searchService.listFavorites(),
        searchService.listRecents(),
        searchService.getSearchIndexStatus()
      ]);

      if (searchRes.status === 'fulfilled') {
        const searchData = searchRes.value.data || {};
        setResults(searchData.items || []);
        setTotalResults(searchData.total ?? (searchData.items || []).length);
        setFacets(searchData.facets || { byEntityType: {}, byStatus: {} });
        if (searchData.transportMode) {
          setTransportMode(searchData.transportMode);
        }
      } else {
        setError(searchRes.reason?.message || 'Unable to execute global search.');
      }

      if (favRes.status === 'fulfilled') setFavorites(favRes.value.data?.items || []);
      if (recRes.status === 'fulfilled') setRecents(recRes.value.data?.items || []);
      if (idxRes.status === 'fulfilled') {
        setCheckpoint(idxRes.value.data?.checkpoint || null);
        if (idxRes.value.data?.transportMode) {
          setTransportMode(idxRes.value.data.transportMode);
        }
      }
    } catch (err) {
      setError(err.message || 'Unable to load Universal Search workspace.');
    } finally {
      setLoading(false);
    }
  }, [activeOrganizationId, queryText, entityTypeFilter, statusFilter, categoryFilter]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      const initialQ = params.get('q');
      if (initialQ) setQueryText(initialQ);
    }
  }, []);

  useEffect(() => {
    loadDiscovery();
  }, [loadDiscovery]);

  async function handleOpenSearchItem(row) {
    try {
      await searchService.recordRecentItem({
        itemType: 'RECORD',
        entityType: row.entityType,
        entityId: row.entityId,
        title: row.title,
        subtitle: row.subtitle || null,
        actionUrl: row.actionUrl
      });
    } catch {
      // Do not block navigation if recent logging fails silently
    }
    router.push(row.actionUrl || '/');
  }

  async function handlePinFavorite(row) {
    try {
      await searchService.addFavorite({
        itemType: 'RECORD',
        entityType: row.entityType,
        entityId: row.entityId,
        title: row.title,
        subtitle: row.subtitle || null,
        actionUrl: row.actionUrl
      });
      notify.success('Pinned to Favorites', row.title);
      await loadDiscovery();
    } catch (err) {
      notify.error('Could not pin favorite', err.message);
    }
  }

  async function handleOpenFavorite(fav) {
    try {
      const res = await searchService.openFavorite(fav.id);
      router.push(res.data?.favorite?.actionUrl || '/');
    } catch (err) {
      notify.error('Bookmark inaccessible', err.message);
      await loadDiscovery();
    }
  }

  async function handleRemoveFavorite(favId) {
    try {
      await searchService.removeFavorite(favId);
      notify.success('Favorite removed');
      await loadDiscovery();
    } catch (err) {
      notify.error('Could not remove favorite', err.message);
    }
  }

  async function handleClearRecents() {
    try {
      await searchService.clearRecents();
      notify.success('Recent history cleared');
      await loadDiscovery();
    } catch (err) {
      notify.error('Could not clear recents', err.message);
    }
  }

  async function handleSyncIndex(mode) {
    try {
      const res = await searchService.syncSearchIndex({ mode });
      notify.success(
        `Search index ${mode.toLowerCase()} complete`,
        `${res.data?.indexedCount ?? 0} total projection(s) indexed cleanly.`
      );
      await loadDiscovery();
    } catch (err) {
      notify.error('Index sync failed', err.message);
    }
  }

  const searchColumns = [
    {
      key: 'title',
      label: 'Record',
      render: (row) => (
        <div>
          <strong>{row.title}</strong>
          <div className={styles.mono}>
            {row.entityType}
            {row.identifier ? ` · ${row.identifier}` : ''}
            {row.subtitle ? ` · ${row.subtitle}` : ''}
          </div>
        </div>
      )
    },
    {
      key: 'status',
      label: 'Status',
      render: (row) => <StatusBadge label={row.status} variant={toneForStatus(row.status)} />
    },
    {
      key: 'entityUpdatedAt',
      label: 'Updated',
      render: (row) => (row.entityUpdatedAt ? new Date(row.entityUpdatedAt).toLocaleString() : '—')
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (row) => (
        <div className={searchStyles.actionRow}>
          <Button size="sm" variant="primary" onClick={() => handleOpenSearchItem(row)}>
            Open
          </Button>
          <PermissionGate permission={PERMISSIONS.SEARCH_PREFERENCES_MANAGE}>
            <Button size="sm" variant="secondary" onClick={() => handlePinFavorite(row)}>
              Pin Favorite
            </Button>
          </PermissionGate>
        </div>
      )
    }
  ];

  const favoriteColumns = [
    {
      key: 'title',
      label: 'Bookmark',
      render: (row) => (
        <div>
          <strong>{row.title}</strong>
          <div className={styles.mono}>
            {row.itemType}
            {row.entityType ? ` · ${row.entityType}` : ''}
            {row.subtitle ? ` · ${row.subtitle}` : ''}
          </div>
        </div>
      )
    },
    {
      key: 'accessible',
      label: 'Access Check',
      render: (row) => (
        <StatusBadge
          label={row.accessRevoked ? 'Access Revoked' : 'Authorized'}
          variant={row.accessRevoked ? 'danger' : 'success'}
        />
      )
    },
    {
      key: 'actions',
      label: 'Actions',
      render: (row) => (
        <div className={searchStyles.actionRow}>
          {!row.accessRevoked ? (
            <Button size="sm" variant="primary" onClick={() => handleOpenFavorite(row)}>
              Open
            </Button>
          ) : null}
          <PermissionGate permission={PERMISSIONS.SEARCH_PREFERENCES_MANAGE}>
            <Button size="sm" variant="secondary" onClick={() => handleRemoveFavorite(row.id)}>
              Unpin
            </Button>
          </PermissionGate>
        </div>
      )
    }
  ];

  const recentColumns = [
    {
      key: 'title',
      label: 'Recent Item / Query',
      render: (row) => (
        <div>
          <strong>{row.title}</strong>
          <div className={styles.mono}>
            {row.itemType}
            {row.entityType ? ` · ${row.entityType}` : ''} · Visits: {row.accessCount}
          </div>
        </div>
      )
    },
    {
      key: 'lastAccessedAt',
      label: 'Last Accessed',
      render: (row) => (row.lastAccessedAt ? new Date(row.lastAccessedAt).toLocaleString() : '—')
    },
    {
      key: 'open',
      label: 'Reopen',
      render: (row) =>
        row.searchQuery ? (
          <Button
            size="sm"
            variant="secondary"
            onClick={() => {
              setQueryText(row.searchQuery);
              setActiveTab('search');
            }}
          >
            Run Search
          </Button>
        ) : row.actionUrl ? (
          <Button size="sm" variant="secondary" onClick={() => router.push(row.actionUrl)}>
            Open
          </Button>
        ) : null
    }
  ];

  const entityFacets = Object.entries(facets?.byEntityType || {});

  return (
    <ListWorkspaceTemplate
      header={{
        eyebrow: 'Navigation & Discovery',
        title: 'Universal Search & Command Center',
        subtitle:
          'Permission-filtered PostgreSQL FTS + trigram search across records, pinned favorites, recent history, and index sync health.',
        actions: (
          <div className={searchStyles.actionRow}>
            <PermissionGate permission={PERMISSIONS.SEARCH_PREFERENCES_MANAGE}>
              <Button variant="secondary" onClick={handleClearRecents}>
                Clear Recents
              </Button>
            </PermissionGate>
            <PermissionGate permission={PERMISSIONS.SEARCH_INDEX_MANAGE}>
              <Button variant="secondary" onClick={() => handleSyncIndex('INCREMENTAL')}>
                Sync Outbox Index
              </Button>
              <Button variant="primary" onClick={() => handleSyncIndex('REBUILD')}>
                Rebuild Tenant Index
              </Button>
            </PermissionGate>
          </div>
        )
      }}
      metrics={[
        { label: 'Authorized Matches', value: String(totalResults) },
        { label: 'Pinned Favorites', value: String(favorites.length) },
        { label: 'Authorized Recents', value: String(recents.length) },
        {
          label: 'Indexed Projections',
          value: String(checkpoint?.indexedCount ?? results.length)
        }
      ]}
      toolbar={
        <div className={styles.fieldStack}>
          <div className={searchStyles.metaBanner}>
            <div>
              <strong>Engine:</strong> <span className={styles.mono}>{transportMode}</span> ·{' '}
              <strong>Sync Status:</strong>{' '}
              <StatusBadge
                label={checkpoint?.lastSyncStatus || 'ACTIVE'}
                variant={toneForStatus(checkpoint?.lastSyncStatus || 'ACTIVE')}
              />
              {checkpoint?.lastErrorMessage ? (
                <span className={styles.helpText}>
                  {' '}
                  · Last Error: {checkpoint.lastErrorMessage}
                </span>
              ) : null}
            </div>
          </div>

          <div className={searchStyles.tabBar} role="tablist" aria-label="Discovery Sections">
            {[
              { id: 'search', label: `Global Search (${totalResults})` },
              { id: 'favorites', label: `Favorites (${favorites.length})` },
              { id: 'recents', label: `Recent Items (${recents.length})` }
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`${searchStyles.tabBtn} ${activeTab === tab.id ? searchStyles.tabBtnActive : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {activeTab === 'search' ? (
            <>
              <FilterBar
                actions={
                  <Button variant="primary" onClick={loadDiscovery} disabled={loading}>
                    Search
                  </Button>
                }
              >
                <FormField id="sr-query" label="Search Query (Title, SKU, Code, Typo-Tolerant)">
                  <TextInput
                    placeholder="e.g. Titanium Gearbox, CUST-001, Manual..."
                    value={queryText}
                    onChange={(e) => setQueryText(e.target.value)}
                  />
                </FormField>
                <FormField id="sr-type" label="Entity Type">
                  <SelectInput
                    value={entityTypeFilter}
                    onChange={(e) => setEntityTypeFilter(e.target.value)}
                  >
                    <option value="">All Permitted Types</option>
                    {SEARCH_ENTITY_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </SelectInput>
                </FormField>
                <FormField id="sr-status" label="Status">
                  <SelectInput
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                  >
                    <option value="">Any Status</option>
                    <option value="ACTIVE">ACTIVE</option>
                    <option value="INACTIVE">INACTIVE</option>
                    <option value="ARCHIVED">ARCHIVED</option>
                  </SelectInput>
                </FormField>
                <FormField id="sr-cat" label="Category">
                  <TextInput
                    placeholder="STOCK_ITEM, CONTRACT..."
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                  />
                </FormField>
              </FilterBar>

              {entityFacets.length > 0 ? (
                <div className={searchStyles.facetStrip} aria-label="Authorized Entity Facets">
                  <button
                    type="button"
                    className={`${searchStyles.facetBtn} ${!entityTypeFilter ? searchStyles.facetBtnActive : ''}`}
                    onClick={() => setEntityTypeFilter('')}
                  >
                    All ({totalResults})
                  </button>
                  {entityFacets.map(([type, count]) => (
                    <button
                      key={type}
                      type="button"
                      className={`${searchStyles.facetBtn} ${entityTypeFilter === type ? searchStyles.facetBtnActive : ''}`}
                      onClick={() => setEntityTypeFilter(entityTypeFilter === type ? '' : type)}
                    >
                      {type} ({count})
                    </button>
                  ))}
                </div>
              ) : null}
            </>
          ) : null}
        </div>
      }
    >
      {error ? <ValidationSummary message={error} /> : null}

      {activeTab === 'search' ? (
        <DataTable
          columns={searchColumns}
          rows={results}
          loading={loading}
          emptyState={
            <EmptyState
              icon="search"
              title="No Matching Authorized Records"
              description="Try broadening your search filter or query. Restricted records are hidden automatically."
            />
          }
        />
      ) : null}

      {activeTab === 'favorites' ? (
        <DataTable
          columns={favoriteColumns}
          rows={favorites}
          loading={loading}
          emptyState={
            <EmptyState
              icon="star"
              title="No Favorites Yet"
              description="Pin frequently used products, customers, documents, or screens from Global Search for quick navigation."
            />
          }
        />
      ) : null}

      {activeTab === 'recents' ? (
        <DataTable
          columns={recentColumns}
          rows={recents}
          loading={loading}
          emptyState={
            <EmptyState
              icon="clock"
              title="No Recent Items"
              description="Recently visited records, searches, and screens in this organization will appear here cleanly."
            />
          }
        />
      ) : null}
    </ListWorkspaceTemplate>
  );
}

export default function SearchPage() {
  return (
    <RouteAccessGuard anyPermissions={[PERMISSIONS.SEARCH_GLOBAL_QUERY]}>
      <UniversalSearchBody />
    </RouteAccessGuard>
  );
}
