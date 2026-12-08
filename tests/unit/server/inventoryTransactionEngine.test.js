'use strict';

const domain = require('../../../server/src/modules/inventory/domain/engine');

describe('Phase 21 Inventory Transaction Engine Domain Rules', () => {
  test('resolves direct, inverse, identity UOM conversions with NUMERIC(20,4) precision and rejects zero/underflow', () => {
    const conversions = [
      {
        id: 'c1',
        from_uom_id: 'box',
        to_uom_id: 'pcs',
        conversion_factor: '12.000000',
        status: 'ACTIVE'
      },
      {
        id: 'c2',
        from_uom_id: 'pack',
        to_uom_id: 'box',
        conversion_factor: '4.000000',
        status: 'ACTIVE'
      }
    ];

    const same = domain.resolveUomConversion({
      enteredQuantity: '5.25',
      enteredUomId: 'pcs',
      productBaseUomId: 'pcs',
      conversions
    });
    expect(same.conversionFactor).toBe('1.000000');
    expect(same.baseQuantity).toBe('5.2500');

    const direct = domain.resolveUomConversion({
      enteredQuantity: '2.5',
      enteredUomId: 'box',
      productBaseUomId: 'pcs',
      conversions
    });
    expect(direct.conversionFactor).toBe('12.000000');
    expect(direct.baseQuantity).toBe('30.0000');

    const inverse = domain.resolveUomConversion({
      enteredQuantity: '2',
      enteredUomId: 'box',
      productBaseUomId: 'pack',
      conversions
    });
    expect(inverse.conversionFactor).toBe('0.250000');
    expect(inverse.baseQuantity).toBe('0.5000');

    expect(() =>
      domain.resolveUomConversion({
        enteredQuantity: '1',
        enteredUomId: 'liter',
        productBaseUomId: 'pcs',
        conversions
      })
    ).toThrow(/No active UOM conversion/);

    expect(() =>
      domain.resolveUomConversion({
        enteredQuantity: '0.00001',
        enteredUomId: 'pcs',
        productBaseUomId: 'pcs',
        conversions
      })
    ).toThrow(/rounds to zero/);
  });

  test('enforces stock eligibility, integer rules, batch/serial tracking, and computes weighted average cost cleanly', () => {
    expect(() =>
      domain.assertProductStockEligible(
        { sku: 'SRV-01', product_type: 'SERVICE', status: 'ACTIVE', tracking_type: 'NONE' },
        { quantity: '1' },
        {}
      )
    ).toThrow(/does not track physical stock/);

    expect(() =>
      domain.assertProductStockEligible(
        {
          sku: 'UNIT-01',
          product_type: 'STOCK_ITEM',
          status: 'ACTIVE',
          tracking_type: 'NONE',
          inventory_config: { allowFractional: false }
        },
        { quantity: '1.5' },
        {}
      )
    ).toThrow(/enforces integer quantities/);

    expect(() =>
      domain.assertProductStockEligible(
        { sku: 'LOT-01', product_type: 'STOCK_ITEM', status: 'ACTIVE', tracking_type: 'BATCH' },
        { quantity: '5' },
        {}
      )
    ).toThrow(/requires a batchNumber/);

    const avgCost = domain.computeWeightedAverageCost({
      currentOnHandQty: '24.0000',
      currentValuationCost: '10.0000',
      incomingBaseQty: '6.0000',
      incomingUnitCost: '20.0000'
    });
    expect(avgCost).toBe('12.0000');
  });

  test('resolves scoped policies by precedence and enforces negative stock, backdating, future dates, fiscal years, and period locks', () => {
    const effective = domain.resolveEffectiveInventoryPolicy({
      scopedPolicies: [
        {
          scope_type: 'ORGANIZATION',
          allow_negative_stock: false,
          allow_backdating: true,
          max_backdate_days: 30,
          strict_period_lock: true
        },
        {
          scope_type: 'BRANCH',
          scope_id: 'br-1',
          allow_negative_stock: true,
          allow_backdating: false,
          max_backdate_days: 0,
          strict_period_lock: true
        }
      ],
      companyId: 'co-1',
      branchId: 'br-1',
      locationId: 'loc-1'
    });
    expect(effective.resolvedFromScope).toBe('BRANCH');
    expect(effective.allowNegativeStock).toBe(true);
    expect(effective.allowBackdating).toBe(false);

    const now = new Date('2026-12-08T12:00:00.000Z');
    const orgPolicy = domain.resolveEffectiveInventoryPolicy({
      scopedPolicies: [
        {
          scope_type: 'ORGANIZATION',
          allow_negative_stock: false,
          allow_backdating: true,
          max_backdate_days: 5,
          allow_future_posting: false,
          strict_period_lock: true
        }
      ]
    });

    expect(() =>
      domain.assertPostingDatePermitted({
        effectiveAt: '2026-12-10T10:00:00.000Z',
        now,
        policy: orgPolicy
      })
    ).toThrow(/Future-dated inventory posting/);

    expect(() =>
      domain.assertPostingDatePermitted({
        effectiveAt: '2026-12-01T10:00:00.000Z',
        now,
        policy: orgPolicy
      })
    ).toThrow(/exceeds maximum allowed backdate window/);

    expect(() =>
      domain.assertPostingDatePermitted({
        effectiveAt: '2026-12-05T10:00:00.000Z',
        now,
        policy: orgPolicy,
        fiscalYears: [
          {
            code: 'FY26-LOCKED',
            start_date: '2026-12-01',
            end_date: '2026-12-31',
            status: 'LOCKED'
          }
        ]
      })
    ).toThrow(/LOCKED fiscal year/);

    expect(() =>
      domain.assertPostingDatePermitted({
        effectiveAt: '2026-12-05T10:00:00.000Z',
        now,
        policy: orgPolicy,
        periodLocks: [
          {
            scope_type: 'ORGANIZATION',
            period_name: 'DEC-WEEK1',
            start_date: '2026-12-04',
            end_date: '2026-12-06',
            lock_status: 'LOCKED',
            allow_reversal_into_locked: true
          }
        ]
      })
    ).toThrow(/LOCKED inventory period/);

    const allowedRev = domain.assertPostingDatePermitted({
      effectiveAt: '2026-12-05T10:00:00.000Z',
      now,
      policy: orgPolicy,
      isReversal: true,
      periodLocks: [
        {
          scope_type: 'ORGANIZATION',
          period_name: 'DEC-WEEK1',
          start_date: '2026-12-04',
          end_date: '2026-12-06',
          lock_status: 'LOCKED',
          allow_reversal_into_locked: true
        }
      ]
    });
    expect(allowedRev).toBe('2026-12-05T10:00:00.000Z');
  });

  test('enforces committed reservation availability and deterministic lock key ordering', () => {
    expect(() =>
      domain.assertAvailabilityForDeduction({
        currentOnHandQty: '20.0000',
        currentReservedQty: '8.0000',
        deductBaseQty: '15.0000',
        allowNegativeStock: false,
        contextLabel: 'WIDGET-A'
      })
    ).toThrow(/Insufficient available stock/);

    const okFulfill = domain.assertAvailabilityForDeduction({
      currentOnHandQty: '20.0000',
      currentReservedQty: '8.0000',
      deductBaseQty: '8.0000',
      releasingReservedQty: '8.0000',
      allowNegativeStock: false
    });
    expect(okFulfill.nextOnHandQty).toBe('12.0000');
    expect(okFulfill.nextReservedQty).toBe('0.0000');
    expect(okFulfill.nextAvailableQty).toBe('12.0000');

    const sorted = domain.sortBalanceKeys([
      { locationId: 'loc-b', productId: 'prod-1', trackingKey: 'STANDARD', baseUomId: 'u1' },
      { locationId: 'loc-a', productId: 'prod-2', trackingKey: 'STANDARD', baseUomId: 'u1' },
      { locationId: 'loc-b', productId: 'prod-1', trackingKey: 'STANDARD', baseUomId: 'u1' }
    ]);
    expect(sorted).toHaveLength(2);
    expect(sorted[0].locationId).toBe('loc-a');
    expect(sorted[1].locationId).toBe('loc-b');
  });
});
