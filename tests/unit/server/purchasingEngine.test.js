'use strict';

const domain = require('../../../server/src/modules/purchasing/domain/engine');

describe('Phase 23 Purchasing & Procurement Domain Engine', () => {
  test('computes decimal-exact line, PO, and requisition totals without float drift', () => {
    const lineA = domain.computePurchaseLineTotals({
      orderedQty: '3.0000',
      unitPrice: '19.99',
      taxRatePct: '7.5'
    });
    expect(lineA.lineSubtotal).toBe('59.9700');
    expect(lineA.lineTaxAmount).toBe('4.4978');
    expect(lineA.lineTotal).toBe('64.4678');

    const lineB = domain.computePurchaseLineTotals({
      orderedQty: '2.5000',
      unitPrice: '10.00',
      taxRatePct: '0'
    });
    const totals = domain.computePurchaseOrderTotals([lineA, lineB]);
    expect(totals.subtotalAmount).toBe('84.9700');
    expect(totals.taxAmount).toBe('4.4978');
    expect(totals.totalAmount).toBe('89.4678');

    const reqTotals = domain.computeRequisitionTotals([
      { requestedQty: '4', estimatedUnitPrice: '12.50' },
      { requestedQty: '2', estimatedUnitPrice: '7.25' }
    ]);
    expect(reqTotals.estimatedTotal).toBe('64.5000');
  });

  test('enforces SoD self-approval block and supplier delivery/terms snapshot math', () => {
    expect(() =>
      domain.assertMakerCheckerSoD({
        actionLabel: 'approve or reject',
        actorUserId: 'user-1',
        creatorUserId: 'user-1'
      })
    ).toThrow(/Segregation of Duties violation/);

    expect(() =>
      domain.assertMakerCheckerSoD({
        actionLabel: 'approve or reject',
        actorUserId: 'user-2',
        creatorUserId: 'user-1'
      })
    ).not.toThrow();

    expect(domain.addDaysToIsoDate('2026-12-10', 14)).toBe('2026-12-24');
    const snap = domain.buildPaymentTermSnapshot(
      { supplier_code: 'SUP-01', name: 'Apex Parts', lead_time_days: 7, payment_term_id: 'pt-1' },
      {
        id: 'pt-1',
        code: 'NET30',
        name: 'Net 30 Days',
        due_days: 30,
        discount_days: 10,
        discount_percent: '2.0000'
      }
    );
    expect(snap.code).toBe('NET30');
    expect(snap.netDays).toBe(30);
    expect(snap.leadTimeDays).toBe(7);
  });

  test('evaluates partial receipts, discrepancies, over-delivery tolerance, and commitment liquidation', () => {
    const poLine = {
      line_number: 1,
      ordered_qty: '10.0000',
      received_qty: '4.0000',
      accepted_qty: '4.0000',
      rejected_qty: '0.0000',
      unit_price: '25.0000',
      tax_rate_pct: '10.0000'
    };

    expect(() =>
      domain.evaluateReceiptLineProgress({
        poLine,
        lineInput: {
          receivedQty: '3',
          acceptedQty: '2',
          rejectedQty: '0',
          discrepancyType: 'NONE'
        },
        overDeliveryTolerancePct: '0.0000'
      })
    ).toThrow(/acceptedQty.*rejectedQty.*must equal receivedQty/);

    expect(() =>
      domain.evaluateReceiptLineProgress({
        poLine,
        lineInput: {
          receivedQty: '7',
          acceptedQty: '7',
          rejectedQty: '0',
          discrepancyType: 'NONE'
        },
        overDeliveryTolerancePct: '0.0000'
      })
    ).toThrow(/Over-delivery blocked/);

    const evalRes = domain.evaluateReceiptLineProgress({
      poLine,
      lineInput: {
        receivedQty: '6',
        acceptedQty: '5',
        rejectedQty: '1',
        discrepancyType: 'DAMAGED'
      },
      overDeliveryTolerancePct: '0.0000'
    });
    expect(evalRes.acceptedQty).toBe('5.0000');
    expect(evalRes.rejectedQty).toBe('1.0000');
    expect(evalRes.discrepancyType).toBe('DAMAGED');
    expect(evalRes.discrepancyQty).toBe('1.0000');
    expect(evalRes.lineAcceptedAmount).toBe('125.0000');
    expect(evalRes.lineTaxAmount).toBe('12.5000');

    expect(
      domain.computePoFulfillmentStatus([
        {
          ordered_qty: '10.0000',
          cancelled_qty: '0.0000',
          accepted_qty: '9.0000',
          received_qty: '10.0000'
        }
      ])
    ).toBe('PARTIALLY_RECEIVED');

    expect(
      domain.computePoFulfillmentStatus([
        {
          ordered_qty: '10.0000',
          cancelled_qty: '1.0000',
          accepted_qty: '9.0000',
          received_qty: '10.0000'
        }
      ])
    ).toBe('RECEIVED');

    const comm = domain.computeCommitmentProgress({
      committedAmount: '500.0000',
      liquidatedAmount: '250.0000',
      releasedAmount: '0.0000'
    });
    expect(comm.status).toBe('PARTIALLY_LIQUIDATED');
    expect(comm.remainingAmount).toBe('250.0000');
  });

  test('enforces purchase return bounds strictly within accepted minus returned quantities', () => {
    const poLine = {
      line_number: 1,
      accepted_qty: '5.0000',
      returned_qty: '2.0000',
      unit_price: '40.0000',
      tax_rate_pct: '5.0000'
    };

    expect(() => domain.computeReturnLineBounds({ poLine, returnQty: '4.0000' })).toThrow(
      /exceeds returnable accepted quantity \(3\.0000\)/
    );

    const bounds = domain.computeReturnLineBounds({ poLine, returnQty: '2.0000' });
    expect(bounds.lineTotal).toBe('80.0000');
    expect(bounds.lineTax).toBe('4.0000');
  });
});
