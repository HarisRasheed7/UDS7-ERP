'use strict';

const { PERMISSIONS } = require('../../../shared');
const {
  searchProjection,
  createSearchAdapterRegistry
} = require('../../../server/src/modules/search');

describe('Phase 20 Universal Search Projections, Confidential Field Redaction & Adapter Registry', () => {
  it('excludes confidential product cost fields and sets restricted document permissions fail-closed', () => {
    const productProj = searchProjection.buildProductProjection({
      id: '11111111-1111-4111-8111-111111111111',
      sku: 'SKU-PRO-99',
      name: 'Precision Hydraulic Pump',
      description: 'Heavy duty variable displacement unit',
      product_type: 'STOCK_ITEM',
      standard_cost: '9876.5400',
      selling_price: '12500.0000',
      currency_code: 'USD',
      status: 'ACTIVE'
    });

    expect(productProj.requiredPermission).toBe(PERMISSIONS.PRODUCTS_CATALOG_VIEW);
    expect(productProj.searchableText).not.toContain('9876.5400');
    expect(JSON.stringify(productProj.metadata)).not.toContain('9876.5400');
    expect(productProj.actionUrl).toBe('/master-data/products');

    const restrictedDocProj = searchProjection.buildDocumentProjection({
      id: '22222222-2222-4222-8222-222222222222',
      title: 'Executive Salary Addendum',
      original_filename: 'exec_comp.pdf',
      category: 'IDENTITY',
      description: 'Top-secret compensation details',
      visibility_scope: 'RESTRICTED',
      scan_status: 'CLEAN',
      status: 'ACTIVE'
    });
    expect(restrictedDocProj.requiredPermission).toBe(PERMISSIONS.DOCUMENTS_ADMIN_MANAGE);
    expect(restrictedDocProj.sensitivityLevel).toBe('RESTRICTED');
    expect(restrictedDocProj.searchableText).not.toContain('compensation details');

    const quarantinedDocProj = searchProjection.buildDocumentProjection({
      id: '33333333-3333-4333-8333-333333333333',
      title: 'Suspicious Upload',
      original_filename: 'bad.pdf',
      visibility_scope: 'ORGANIZATION',
      scan_status: 'QUARANTINED',
      status: 'ACTIVE'
    });
    expect(quarantinedDocProj.requiredPermission).toBe(PERMISSIONS.DOCUMENTS_ADMIN_MANAGE);
  });

  it('sanitizes actionUrls strictly to safe internal app paths', () => {
    expect(searchProjection.sanitizeActionUrl('/master-data/products')).toBe(
      '/master-data/products'
    );
    expect(searchProjection.sanitizeActionUrl('//evil.example.com/phish', '/search')).toBe(
      '/search'
    );
    expect(searchProjection.sanitizeActionUrl('javascript:alert(1)', '/search')).toBe('/search');
  });

  it('exposes permission-mapped Command Center catalog and degrades external search adapters cleanly', async () => {
    const catalog = searchProjection.buildCommandCenterCatalog();
    expect(
      catalog.some(
        (c) =>
          c.label === 'Create Product' &&
          c.requiredPermission === PERMISSIONS.PRODUCTS_CATALOG_CREATE
      )
    ).toBe(true);
    expect(
      catalog.some(
        (c) =>
          c.label === 'Rebuild Search Index' &&
          c.requiredPermission === PERMISSIONS.SEARCH_INDEX_MANAGE
      )
    ).toBe(true);

    const pgDefault = createSearchAdapterRegistry();
    expect(pgDefault.mode).toBe('POSTGRES_PGTRGM_FTS');
    expect((await pgDefault.notifyUpsert({})).mode).toBe('POSTGRES_PGTRGM_FTS');

    const failingExternal = createSearchAdapterRegistry({
      externalAdapter: {
        name: 'MEILISEARCH',
        async upsertDocument() {
          throw new Error('Search cluster down');
        },
        async deleteDocument() {
          throw new Error('Search cluster down');
        }
      }
    });
    const degraded = await failingExternal.notifyUpsert({ id: 'x' });
    expect(degraded.mode).toBe('POSTGRES_PGTRGM_FTS_FALLBACK');
    expect(degraded.syncedExternal).toBe(false);
  });
});
