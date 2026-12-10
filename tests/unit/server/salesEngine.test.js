'use strict';

const domain = require('../../../server/src/modules/sales/domain/engine');

describe('Phase 25 Sales Order & Fulfillment Domain Engine', () => {
  test('computes Decimal.js line pricing, discount subtraction, taxable net, and document threshold triggers', () => {
    const standardLine = domain.computeSalesLinePricing({
      quantity: '3',
      listUnitPrice: '100.0000',
      discountPct: '10',
      taxRatePct: '10'
    });
    expect(standardLine.priceOverridden).toBe(false);
    expect(standardLine.lineSubtotal).toBe('300.0000');
    expect(standardLine.lineDiscountAmount).toBe('30.0000');
    expect(standardLine.lineTaxAmount).toBe('27.0000');
    expect(standardLine.lineTotal).toBe('297.0000');

    const highDiscountLine = domain.computeSalesLinePricing({
      quantity: '2',
      listUnitPrice: '50.0000',
      unitPrice: '45.0000',
      discountPct: '20',
      taxRatePct: '0'
    });
    expect(highDiscountLine.priceOverridden).toBe(true);
    expect(highDiscountLine.lineSubtotal).toBe('90.0000');
    expect(highDiscountLine.lineDiscountAmount).toBe('18.0000');
    expect(highDiscountLine.lineTotal).toBe('72.0000');

    const totals = domain.computeSalesDocumentTotals([standardLine, highDiscountLine]);
    expect(totals.subtotalAmount).toBe('390.0000');
    expect(totals.discountAmount).toBe('48.0000');
    expect(totals.taxAmount).toBe('27.0000');
    expect(totals.totalAmount).toBe('369.0000');
    expect(totals.requiresDiscountApproval).toBe(true);
  });

  test('enforces price override and discount apply permissions', () => {
    const overriddenLine = domain.computeSalesLinePricing({
      quantity: '1',
      listUnitPrice: '50.0000',
      unitPrice: '40.0000',
      discountPct: '0',
      taxRatePct: '0'
    });

    expect(() =>
      domain.assertPriceAndDiscountPermissions({
        computedLines: [overriddenLine],
        hasPriceOverridePermission: false,
        hasDiscountApplyPermission: true
      })
    ).toThrow(/sales\.price\.override/);

    const discountedLine = domain.computeSalesLinePricing({
      quantity: '1',
      listUnitPrice: '50.0000',
      discountPct: '5',
      taxRatePct: '0'
    });

    expect(() =>
      domain.assertPriceAndDiscountPermissions({
        computedLines: [discountedLine],
        hasPriceOverridePermission: true,
        hasDiscountApplyPermission: false
      })
    ).toThrow(/sales\.discount\.apply/);
  });

  test('enforces customer credit capacity and maker-checker SoD', () => {
    expect(() =>
      domain.assertMakerCheckerSoD({
        actionLabel: 'approve high discount on',
        actorUserId: 'user-1',
        creatorUserId: 'user-1'
      })
    ).toThrow(/Segregation of Duties/);

    expect(() =>
      domain.assertCustomerCreditCapacity({
        customer: { status: 'ACTIVE', credit_limit: '500.0000', customer_code: 'CUST-1' },
        openOrderExposureAmount: '400.0000',
        candidateOrderAmount: '150.0000'
      })
    ).toThrow(/credit limit exceeded/);

    const ok = domain.assertCustomerCreditCapacity({
      customer: { status: 'ACTIVE', credit_limit: '500.0000', customer_code: 'CUST-1' },
      openOrderExposureAmount: '300.0000',
      candidateOrderAmount: '200.0000'
    });
    expect(ok.checked).toBe(true);
    expect(ok.projectedExposure).toBe('500.0000');
  });

  test('plans proportional partial deliveries, guards over-delivery, and bounds sales returns', () => {
    const orderLines = [
      {
        id: 'sol-1',
        line_number: 1,
        product_id: 'p1',
        variant_id: null,
        uom_id: 'uom1',
        ordered_qty: '10.0000',
        delivered_qty: '4.0000',
        returned_qty: '1.0000',
        cancelled_qty: '0.0000',
        line_subtotal: '1000.0000',
        line_discount_amount: '100.0000',
        line_tax_amount: '90.0000',
        inventory_reservation_id: 'res-1'
      }
    ];

    expect(() =>
      domain.planOrderDeliveryAllocations({
        orderLines,
        requestedLines: [{ salesOrderLineId: 'sol-1', deliveredQty: '7' }]
      })
    ).toThrow(/exceeds remaining deliverable quantity/);

    const delPlan = domain.planOrderDeliveryAllocations({
      orderLines,
      requestedLines: [{ salesOrderLineId: 'sol-1', deliveredQty: '5' }]
    });
    expect(delPlan.totalNetAmount).toBe('450.0000');
    expect(delPlan.totalTaxAmount).toBe('45.0000');
    expect(delPlan.totalGrossAmount).toBe('495.0000');

    expect(
      domain.resolveOrderStatusAfterDelivery([
        { ordered_qty: '10', delivered_qty: '6', cancelled_qty: '0' }
      ])
    ).toBe('PARTIALLY_FULFILLED');
    expect(
      domain.resolveOrderStatusAfterDelivery([
        { ordered_qty: '10', delivered_qty: '10', cancelled_qty: '0' }
      ])
    ).toBe('FULFILLED');

    expect(() =>
      domain.planSalesReturnLines({
        orderLines,
        requestedLines: [{ salesOrderLineId: 'sol-1', returnQty: '4' }]
      })
    ).toThrow(/exceeds returnable delivered quantity/);

    const retPlan = domain.planSalesReturnLines({
      orderLines,
      requestedLines: [{ salesOrderLineId: 'sol-1', returnQty: '2' }]
    });
    expect(retPlan.totalNetRefund).toBe('180.0000');
    expect(retPlan.totalTaxRefund).toBe('18.0000');
    expect(retPlan.totalGrossRefund).toBe('198.0000');
  });
});
