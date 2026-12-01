/**
 * Pure deterministic data-table sorting, pagination, column filtering, and selection helpers.
 */

export function sortTableRows(
  rows = [],
  { sortKey = null, sortDirection = 'asc', columns = [] } = {}
) {
  if (!Array.isArray(rows) || !sortKey) {
    return Array.isArray(rows) ? rows : [];
  }

  const colDef = columns.find((c) => c.key === sortKey);
  const multiplier = sortDirection === 'desc' ? -1 : 1;

  return [...rows].sort((a, b) => {
    const rawA = colDef?.sortValue ? colDef.sortValue(a) : a?.[sortKey];
    const rawB = colDef?.sortValue ? colDef.sortValue(b) : b?.[sortKey];

    if (rawA === rawB) return 0;
    if (rawA === null || rawA === undefined) return 1;
    if (rawB === null || rawB === undefined) return -1;

    if (typeof rawA === 'number' && typeof rawB === 'number') {
      return (rawA - rawB) * multiplier;
    }

    return String(rawA).localeCompare(String(rawB), undefined, { numeric: true }) * multiplier;
  });
}

export function paginateTableRows(rows = [], { page = 1, pageSize = 25 } = {}) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const safePageSize = Math.max(1, Number(pageSize) || 25);
  const totalPages = Math.max(1, Math.ceil(safeRows.length / safePageSize));
  const clampedPage = Math.min(Math.max(1, Number(page) || 1), totalPages);
  const start = (clampedPage - 1) * safePageSize;

  return {
    items: safeRows.slice(start, start + safePageSize),
    page: clampedPage,
    pageSize: safePageSize,
    totalItems: safeRows.length,
    totalPages
  };
}

export function getDefaultVisibleColumns(columns = []) {
  return columns.filter((col) => !col.hiddenByDefault).map((col) => col.key);
}

export function computeNextSortState(current, clickedKey) {
  if (!clickedKey) return current;
  if (current?.sortKey !== clickedKey) {
    return { sortKey: clickedKey, sortDirection: 'asc' };
  }
  if (current.sortDirection === 'asc') {
    return { sortKey: clickedKey, sortDirection: 'desc' };
  }
  return { sortKey: null, sortDirection: 'asc' };
}
