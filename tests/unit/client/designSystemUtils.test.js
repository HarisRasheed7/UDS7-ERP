'use strict';

describe('Phase 11 DataTable Sorting, Pagination & Column Utilities', () => {
  let tableUtils;

  beforeAll(async () => {
    tableUtils = await import('../../../client/src/components/tables/tableUtils.js');
  });

  it('sorts numeric and natural-alphanumeric rows cleanly across asc/desc cycles', () => {
    const rows = [
      { id: 'INV-10', amount: 500 },
      { id: 'INV-2', amount: 1200 },
      { id: 'INV-1', amount: 50 }
    ];

    const sortedByIdAsc = tableUtils.sortTableRows(rows, {
      sortKey: 'id',
      sortDirection: 'asc'
    });
    expect(sortedByIdAsc.map((r) => r.id)).toEqual(['INV-1', 'INV-2', 'INV-10']);

    const sortedByAmountDesc = tableUtils.sortTableRows(rows, {
      sortKey: 'amount',
      sortDirection: 'desc'
    });
    expect(sortedByAmountDesc.map((r) => r.amount)).toEqual([1200, 500, 50]);

    let cycle = tableUtils.computeNextSortState({ sortKey: null, sortDirection: 'asc' }, 'amount');
    expect(cycle).toEqual({ sortKey: 'amount', sortDirection: 'asc' });
    cycle = tableUtils.computeNextSortState(cycle, 'amount');
    expect(cycle).toEqual({ sortKey: 'amount', sortDirection: 'desc' });
    cycle = tableUtils.computeNextSortState(cycle, 'amount');
    expect(cycle).toEqual({ sortKey: null, sortDirection: 'asc' });
  });

  it('paginates rows cleanly and extracts non-hidden default columns', () => {
    const rows = Array.from({ length: 7 }, (_, i) => ({ id: i + 1 }));
    const page2 = tableUtils.paginateTableRows(rows, { page: 2, pageSize: 3 });
    expect(page2.items.map((r) => r.id)).toEqual([4, 5, 6]);
    expect(page2.totalPages).toBe(3);
    expect(page2.page).toBe(2);

    const clamped = tableUtils.paginateTableRows(rows, { page: 99, pageSize: 3 });
    expect(clamped.page).toBe(3);
    expect(clamped.items.map((r) => r.id)).toEqual([7]);

    const cols = tableUtils.getDefaultVisibleColumns([
      { key: 'code' },
      { key: 'name' },
      { key: 'internalNotes', hiddenByDefault: true }
    ]);
    expect(cols).toEqual(['code', 'name']);
  });
});
