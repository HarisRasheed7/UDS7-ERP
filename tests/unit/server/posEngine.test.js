'use strict';

const domain = require('../../../server/src/modules/pos/domain/engine');

describe('Phase 26 POS Core Domain Engine', () => {
  test('computes POS line pricing, discounts, tax, tax-exemption, and enforces cashier permissions', () => {
    const regular = domain.computePosLinePricing({
      quantity: '2',
      listUnitPrice: '50.0000',
      discountPct: '10',
      taxRatePct: '10',
      taxExempt: false
    });
    expect(regular.priceOverridden).toBe(false);
    expect(regular.lineSubtotal).toBe('100.0000');
    expect(regular.lineDiscountAmount).toBe('10.0000');
    expect(regular.lineTaxAmount).toBe('9.0000');
    expect(regular.lineTotal).toBe('99.0000');

    const exempt = domain.computePosLinePricing({
      quantity: '1',
      listUnitPrice: '100.0000',
      unitPrice: '90.0000',
      taxRatePct: '10',
      taxExempt: true
    });
    expect(exempt.priceOverridden).toBe(true);
    expect(exempt.lineTaxAmount).toBe('0.0000');
    expect(exempt.lineTotal).toBe('90.0000');

    const totals = domain.computePosTotals([regular, exempt]);
    expect(totals.subtotalAmount).toBe('190.0000');
    expect(totals.discountAmount).toBe('10.0000');
    expect(totals.taxAmount).toBe('9.0000');
    expect(totals.totalAmount).toBe('189.0000');

    expect(() =>
      domain.assertPosPricingPermissions({
        computedLines: [exempt],
        taxExempt: true,
        taxExemptReason: 'Tax Cert 123',
        hasPriceOverridePermission: false,
        hasDiscountPermission: true,
        hasTaxExemptPermission: true
      })
    ).toThrow(/price_override/);

    expect(() =>
      domain.assertPosPricingPermissions({
        computedLines: [regular],
        taxExempt: true,
        taxExemptReason: '',
        hasPriceOverridePermission: true,
        hasDiscountPermission: true,
        hasTaxExemptPermission: true
      })
    ).toThrow(/exemption reason/);
  });

  test('allocates split payment tenders with exact cash change due and enforces ON_ACCOUNT credit limits', () => {
    const split = domain.allocateSplitPayments({
      totalDueAmount: '150.0000',
      payments: [
        { paymentMethod: 'CARD_TERMINAL', tenderedAmount: '80.0000', tokenLast4: '4242' },
        { paymentMethod: 'CASH', tenderedAmount: '100.0000' }
      ]
    });
    expect(split.paidAmount).toBe('150.0000');
    expect(split.changeDueAmount).toBe('30.0000');
    expect(split.netCashDelta).toBe('70.0000');

    expect(() =>
      domain.allocateSplitPayments({
        totalDueAmount: '100.0000',
        payments: [{ paymentMethod: 'CARD_TERMINAL', tenderedAmount: '120.0000' }]
      })
    ).toThrow(/Non-cash tenders/);

    expect(() =>
      domain.allocateSplitPayments({
        totalDueAmount: '100.0000',
        payments: [{ paymentMethod: 'CASH', tenderedAmount: '90.0000' }]
      })
    ).toThrow(/Insufficient tender/);

    expect(() =>
      domain.assertCustomerOnAccountEligibility({
        customer: { status: 'ACTIVE', credit_limit: '200.0000', name: 'Beta' },
        onAccountAmount: '150.0000',
        openOrderExposureAmount: '100.0000'
      })
    ).toThrow(/credit limit exceeded/);
  });

  test('computes cash movement deltas, shift variances, and bounded POS refunds', () => {
    expect(domain.computeCashMovementDelta({ movementType: 'PAY_IN', amount: '50' })).toBe(
      '50.0000'
    );
    expect(domain.computeCashMovementDelta({ movementType: 'SAFE_DROP', amount: '75' })).toBe(
      '-75.0000'
    );

    const variance = domain.computeShiftCloseVariance({
      expectedCashAmount: '320.0000',
      countedCashAmount: '315.5000'
    });
    expect(variance.cashVarianceAmount).toBe('-4.5000');

    const origLines = [
      {
        id: 'txl-1',
        line_number: 1,
        product_id: 'p1',
        variant_id: null,
        uom_id: 'u1',
        quantity: '4.0000',
        refunded_qty: '1.0000',
        list_unit_price: '25.0000',
        unit_price: '25.0000',
        price_overridden: false,
        discount_pct: '0.0000',
        tax_rate_pct: '10.0000',
        line_subtotal: '100.0000',
        line_discount_amount: '0.0000',
        line_tax_amount: '10.0000'
      }
    ];

    expect(() =>
      domain.planPosRefundLines({
        originalLines: origLines,
        requestedLines: [{ originalLineId: 'txl-1', quantity: '3.5' }]
      })
    ).toThrow(/exceeds refundable remaining quantity/);

    const rfd = domain.planPosRefundLines({
      originalLines: origLines,
      requestedLines: [{ originalLineId: 'txl-1', quantity: '2' }]
    });
    expect(rfd.subtotalAmount).toBe('50.0000');
    expect(rfd.taxAmount).toBe('5.0000');
    expect(rfd.totalAmount).toBe('55.0000');
  });
});
