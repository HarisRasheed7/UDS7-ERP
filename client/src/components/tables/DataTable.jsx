'use client';

import { useMemo, useState } from 'react';
import { Button } from '../common/Button';
import { EmptyState, ErrorRetryState, LoadingState } from '../feedback/StatePanel';
import {
  computeNextSortState,
  getDefaultVisibleColumns,
  paginateTableRows,
  sortTableRows
} from './tableUtils';
import styles from './DataTable.module.css';

/**
 * Reusable Enterprise DataTable supporting sorting, row selection & bulk actions,
 * column visibility controls, pagination, and Loading/Empty/Error states cleanly.
 */
export function DataTable({
  columns = [],
  rows = [],
  getRowId = (row) => row.id,
  loading = false,
  error = null,
  onRetry = null,
  emptyTitle = 'No records available',
  emptyDescription = 'Adjust your filters or create a new record.',
  emptyAction = null,
  selectable = false,
  selectedIds = [],
  onSelectionChange = null,
  bulkActions = null,
  enableColumnToggle = true,
  pageSize = 25,
  caption = null
}) {
  const [sortState, setSortState] = useState({ sortKey: null, sortDirection: 'asc' });
  const [visibleKeys, setVisibleKeys] = useState(() => getDefaultVisibleColumns(columns));
  const [columnMenuOpen, setColumnMenuOpen] = useState(false);
  const [page, setPage] = useState(1);

  const activeColumns = useMemo(() => {
    const keySet = new Set(visibleKeys);
    return columns.filter((col) => keySet.has(col.key));
  }, [columns, visibleKeys]);

  const sortedRows = useMemo(
    () => sortTableRows(rows, { ...sortState, columns }),
    [rows, sortState, columns]
  );

  const paged = useMemo(
    () => paginateTableRows(sortedRows, { page, pageSize }),
    [sortedRows, page, pageSize]
  );

  if (loading) {
    return <LoadingState title="Loading table records" />;
  }

  if (error) {
    return <ErrorRetryState title="Failed to load table data" error={error} onRetry={onRetry} />;
  }

  if (!Array.isArray(rows) || rows.length === 0) {
    return (
      <EmptyState
        eyebrow="Empty Dataset"
        title={emptyTitle}
        description={emptyDescription}
        primaryAction={emptyAction}
      />
    );
  }

  const selectedSet = new Set(selectedIds);
  const allVisibleSelected =
    paged.items.length > 0 && paged.items.every((row) => selectedSet.has(getRowId(row)));

  function toggleRow(id) {
    if (!onSelectionChange) return;
    const next = new Set(selectedIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    onSelectionChange(Array.from(next));
  }

  function toggleAllVisible() {
    if (!onSelectionChange) return;
    const next = new Set(selectedIds);
    if (allVisibleSelected) {
      for (const row of paged.items) {
        next.delete(getRowId(row));
      }
    } else {
      for (const row of paged.items) {
        next.add(getRowId(row));
      }
    }
    onSelectionChange(Array.from(next));
  }

  function toggleColumnVisibility(key) {
    setVisibleKeys((prev) => {
      if (prev.includes(key)) {
        return prev.length > 1 ? prev.filter((k) => k !== key) : prev;
      }
      return [...prev, key];
    });
  }

  return (
    <div className={styles.container}>
      {selectable && selectedIds.length > 0 ? (
        <div className={styles.bulkBar} role="status" aria-live="polite">
          <span>{selectedIds.length} selected</span>
          {bulkActions}
          <Button variant="ghost" size="sm" onClick={() => onSelectionChange?.([])}>
            Clear Selection
          </Button>
        </div>
      ) : null}

      <div className={styles.topControls}>
        <span style={{ fontSize: 'var(--font-size-body-sm)', color: 'var(--color-text-muted)' }}>
          Showing {paged.items.length} of {paged.totalItems} record(s)
        </span>

        {enableColumnToggle ? (
          <div className={styles.columnMenuWrap}>
            <Button
              variant="secondary"
              size="sm"
              aria-expanded={columnMenuOpen}
              onClick={() => setColumnMenuOpen((prev) => !prev)}
            >
              Columns ({activeColumns.length}/{columns.length})
            </Button>

            {columnMenuOpen ? (
              <div className={styles.columnPopover} role="group" aria-label="Visible columns">
                {columns.map((col) => {
                  const checked = visibleKeys.includes(col.key);
                  return (
                    <label key={col.key} className={styles.columnOption}>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleColumnVisibility(col.key)}
                      />
                      <span>{col.label}</span>
                    </label>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={styles.tableScroll}>
        <table className={styles.table}>
          {caption ? <caption className="srOnly">{caption}</caption> : null}
          <thead>
            <tr>
              {selectable ? (
                <th style={{ width: '40px' }}>
                  <input
                    type="checkbox"
                    aria-label="Select all visible rows"
                    checked={allVisibleSelected}
                    onChange={toggleAllVisible}
                  />
                </th>
              ) : null}

              {activeColumns.map((col) => {
                const isSorted = sortState.sortKey === col.key;
                const ariaSort = !col.sortable
                  ? undefined
                  : isSorted
                    ? sortState.sortDirection === 'asc'
                      ? 'ascending'
                      : 'descending'
                    : 'none';

                return (
                  <th
                    key={col.key}
                    aria-sort={ariaSort}
                    className={col.align === 'right' ? styles.alignRight : undefined}
                  >
                    {col.sortable ? (
                      <button
                        type="button"
                        className={styles.sortButton}
                        onClick={() => setSortState((prev) => computeNextSortState(prev, col.key))}
                      >
                        <span>{col.label}</span>
                        <span aria-hidden="true">
                          {isSorted ? (sortState.sortDirection === 'asc' ? '↑' : '↓') : '↕'}
                        </span>
                      </button>
                    ) : (
                      col.label
                    )}
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {paged.items.map((row) => {
              const rowId = getRowId(row);
              const isSelected = selectedSet.has(rowId);

              return (
                <tr key={rowId} className={isSelected ? styles.rowSelected : undefined}>
                  {selectable ? (
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Select row ${rowId}`}
                        checked={isSelected}
                        onChange={() => toggleRow(rowId)}
                      />
                    </td>
                  ) : null}

                  {activeColumns.map((col) => (
                    <td
                      key={col.key}
                      className={col.align === 'right' ? styles.alignRight : undefined}
                    >
                      {typeof col.render === 'function' ? col.render(row) : (row?.[col.key] ?? '—')}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {paged.totalPages > 1 ? (
        <div className={styles.footerBar}>
          <span>
            Page {paged.page} of {paged.totalPages}
          </span>
          <div className={styles.paginationControls}>
            <Button
              variant="secondary"
              size="sm"
              disabled={paged.page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={paged.page >= paged.totalPages}
              onClick={() => setPage((p) => Math.min(paged.totalPages, p + 1))}
            >
              Next
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
