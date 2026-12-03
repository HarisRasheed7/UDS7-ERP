'use strict';

const {
  createCustomerSchema,
  createProductSchema,
  createTaxProfileSchema,
  createUomConversionSchema,
  masterDataImportSchema
} = require('../../../shared');
const {
  assertLifecycleTransition,
  assertNoCategoryCycle,
  convertUomQuantity,
  normalizeCode,
  normalizeLookupText,
  serializeProduct
} = require('../../../server/src/modules/master-data/domain/validation');
const { BusinessRuleError } = require('../../../server/src/utils/errors');

describe('Phase 13 Master Data Validation, Conversions, Cycles & Cost Security', () => {
  it('validates product, customer, tax, UOM conversion, and import schemas without float drift', () => {
    const product = createProductSchema.parse({
      sku: 'SKU-100',
      name: 'Industrial Valve',
      defaultUomId: '11111111-1111-4111-8111-111111111111',
      sellingPrice: 149.95,
      standardCost: '72.125'
    });
    expect(product.sellingPrice).toBe('149.9500');
    expect(product.standardCost).toBe('72.1250');

    expect(() =>
      createProductSchema.parse({
        sku: 'SKU-NEG',
        name: 'Bad Price',
        defaultUomId: '11111111-1111-4111-8111-111111111111',
        sellingPrice: '-5'
      })
    ).toThrow();

    expect(() =>
      createUomConversionSchema.parse({
        fromUomId: '11111111-1111-4111-8111-111111111111',
        toUomId: '11111111-1111-4111-8111-111111111111',
        conversionFactor: '24'
      })
    ).toThrow();

    const tax = createTaxProfileSchema.parse({
      code: 'vat_std',
      name: 'Standard VAT',
      ratePercent: '17.5'
    });
    expect(tax.code).toBe('VAT_STD');
    expect(tax.ratePercent).toBe('17.500000');

    const cust = createCustomerSchema.parse({
      customerCode: 'CUST-01',
      name: 'Northwind Trading',
      creditLimit: '5000'
    });
    expect(cust.creditLimit).toBe('5000.0000');

    const batch = masterDataImportSchema.parse({
      entityType: 'UOMS',
      rows: [{ code: 'BOX', name: 'Box' }]
    });
    expect(batch.mode).toBe('VALIDATE_ONLY');
  });

  it('converts UOM quantities precisely and blocks category hierarchy cycles & invalid lifecycle transitions', () => {
    expect(convertUomQuantity('3', '24')).toBe('72.0000');
    expect(() => convertUomQuantity('1', '0')).toThrow(BusinessRuleError);

    expect(normalizeCode('  sku-abc ')).toBe('SKU-ABC');
    expect(normalizeLookupText('  Acme   Trading  Corp ')).toBe('acme trading corp');

    const categories = [
      { id: 'cat-1', parent_id: null },
      { id: 'cat-2', parent_id: 'cat-1' },
      { id: 'cat-3', parent_id: 'cat-2' }
    ];

    expect(() =>
      assertNoCategoryCycle({ categoryId: 'cat-1', parentId: 'cat-1', categories })
    ).toThrow(BusinessRuleError);
    expect(() =>
      assertNoCategoryCycle({ categoryId: 'cat-1', parentId: 'cat-3', categories })
    ).toThrow(BusinessRuleError);
    expect(() =>
      assertNoCategoryCycle({ categoryId: 'cat-3', parentId: 'cat-1', categories })
    ).not.toThrow();

    expect(() =>
      assertLifecycleTransition({ currentStatus: 'ARCHIVED', targetStatus: 'ARCHIVED' })
    ).toThrow(BusinessRuleError);
    expect(() =>
      assertLifecycleTransition({ currentStatus: 'ARCHIVED', targetStatus: 'ACTIVE' })
    ).not.toThrow();
  });

  it('strips product standardCost, unitMargin, and variant costOverride unless canViewCost is true', () => {
    const rawRow = {
      id: 'prod-1',
      organization_id: 'org-1',
      sku: 'VALVE-01',
      name: 'Precision Valve',
      product_type: 'STOCK_ITEM',
      tracking_type: 'BATCH',
      default_uom_id: 'uom-1',
      currency_code: 'USD',
      selling_price: '200.0000',
      standard_cost: '85.2500',
      status: 'ACTIVE',
      version: 1,
      created_at: new Date(),
      updated_at: new Date()
    };
    const variants = [
      {
        id: 'var-1',
        organization_id: 'org-1',
        product_id: 'prod-1',
        variant_sku: 'VALVE-01-LG',
        name: 'Large',
        selling_price_override: '220.0000',
        cost_override: '95.0000',
        status: 'ACTIVE',
        version: 1,
        updated_at: new Date()
      }
    ];

    const salesView = serializeProduct(rawRow, { canViewCost: false, variants });
    expect(salesView.sellingPrice).toBe('200.0000');
    expect(salesView.costVisible).toBe(false);
    expect('standardCost' in salesView).toBe(false);
    expect('unitMargin' in salesView).toBe(false);
    expect('costOverride' in salesView.variants[0]).toBe(false);

    const financeView = serializeProduct(rawRow, { canViewCost: true, variants });
    expect(financeView.costVisible).toBe(true);
    expect(financeView.standardCost).toBe('85.2500');
    expect(financeView.unitMargin).toBe('114.7500');
    expect(financeView.variants[0].costOverride).toBe('95.0000');
  });
});
