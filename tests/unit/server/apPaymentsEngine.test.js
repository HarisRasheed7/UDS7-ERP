'use strict';

const domain = require('../../../server/src/modules/ap/domain');

describe('Phase 31 Accounts Payable & Supplier Payments Domain Engine', () => {
  test('computes bill lines, withholding tax, 3-way match outcomes, and balanced GL lines', () => {
    const due = domain.computeDueDate({ billDate: '2026-12-01', dueDays: 30 });
    expect(due).toBe('2026-12-31');

    const calc = domain.buildCalculatedBillLines([
      {
        description: 'Cloud Compute Nodes',
        quantity: '2',
        unitPrice: '500.00',
        discountAmount: '100.00',
        taxAmount: '90.00'
      }
    ]);
    expect(calc.subtotalAmount).toBe('1000.0000');
    expect(calc.discountAmount).toBe('100.0000');
    expect(calc.netExTaxAmount).toBe('900.0000');
    expect(calc.taxAmount).toBe('90.0000');
    expect(calc.totalAmount).toBe('990.0000');

    const wht = domain.computeWithholdingTax({
      totalAmount: calc.totalAmount,
      netExTaxAmount: calc.netExTaxAmount,
      whtRatePct: 10,
      taxExempt: false
    });
    expect(wht.withholdingTaxRatePct).toBe('10.0000');
    expect(wht.withholdingTaxAmount).toBe('90.0000');
    expect(wht.netPayableAmount).toBe('900.0000');

    const matched = domain.evaluateThreeWayMatch({
      poLines: [{ ordered_qty: '2', unit_price: '450.0000' }],
      grLines: [{ line_accepted_amount: '900.0000' }],
      billedNetAmount: '900.0000',
      tolerancePct: 2
    });
    expect(matched.matchOutcome).toBe('MATCHED');
    expect(matched.variancePct).toBe('0.0000');

    const held = domain.evaluateThreeWayMatch({
      poLines: [{ ordered_qty: '2', unit_price: '400.0000' }],
      grLines: [{ line_accepted_amount: '800.0000' }],
      billedNetAmount: '900.0000',
      tolerancePct: 2
    });
    expect(held.matchOutcome).toBe('VARIANCE_HOLD');

    const glLines = domain.buildBillPostingGlLines({
      bill: {
        bill_number: 'APB-000001',
        tax_amount: '90.0000',
        net_payable_amount: '900.0000',
        withholding_tax_amount: '90.0000'
      },
      lines: [{ line_total: '990.0000', tax_amount: '90.0000' }],
      controlSettings: {
        payables_control_account_id: 'acct-ap',
        expense_or_grni_account_id: 'acct-grni',
        tax_receivable_account_id: 'acct-itax',
        withholding_tax_payable_account_id: 'acct-wht'
      }
    });
    expect(glLines).toHaveLength(4);
    expect(glLines[0].debitAmount).toBe('900.0000');
    expect(glLines[1].debitAmount).toBe('90.0000');
    expect(glLines[2].creditAmount).toBe('900.0000');
    expect(glLines[3].creditAmount).toBe('90.0000');
  });

  test('enforces SoD, payment holds, supplier holds, and partial allocations', () => {
    expect(() =>
      domain.assertBillMakerCheckerSoD({ actorUserId: 'u1', creatorUserId: 'u1' })
    ).toThrow(/SOD_AP_BILL_MAKER_CHECKER/);

    expect(() =>
      domain.assertPaymentMakerCheckerSoD({ actorUserId: 'u1', creatorUserId: 'u1' })
    ).toThrow(/SOD_AP_PAYMENT_MAKER_CHECKER/);

    expect(() =>
      domain.assertDebitMakerCheckerSoD({ actorUserId: 'u1', creatorUserId: 'u1' })
    ).toThrow(/SOD_AP_DEBIT_MAKER_CHECKER/);

    expect(() =>
      domain.assertSupplierPaymentEligible({
        supplier: { name: 'Vendor X', status: 'ACTIVE' },
        governance: { credit_hold: true, hold_reason: 'KYC Expired' }
      })
    ).toThrow(/credit\/payment hold/);

    const billHeld = {
      id: 'bill-held',
      bill_number: 'APB-000010',
      supplier_id: 'supp-1',
      currency_code: 'USD',
      status: 'POSTED',
      payment_hold: true,
      hold_reason: 'Quality Hold',
      balance_due: '300.0000'
    };
    const billOpen = {
      id: 'bill-open',
      bill_number: 'APB-000011',
      supplier_id: 'supp-1',
      currency_code: 'USD',
      exchange_rate: '1.00000000',
      status: 'POSTED',
      payment_hold: false,
      net_payable_amount: '500.0000',
      paid_amount: '0.0000',
      debited_amount: '0.0000',
      balance_due: '500.0000'
    };
    const payment = {
      id: 'pay-1',
      payment_number: 'APP-000001',
      supplier_id: 'supp-1',
      currency_code: 'USD',
      total_amount: '400.0000',
      unapplied_amount: '400.0000',
      payment_method: 'BANK_TRANSFER'
    };

    expect(() =>
      domain.validatePaymentAllocations({
        payment,
        allocations: [{ billId: 'bill-held', allocatedAmount: '100.00' }],
        billsById: new Map([['bill-held', billHeld]])
      })
    ).toThrow(/PAYMENT HOLD/);

    const alloc = domain.validatePaymentAllocations({
      payment,
      allocations: [{ billId: 'bill-open', allocatedAmount: '200.00' }],
      billsById: new Map([['bill-open', billOpen]])
    });
    expect(alloc.totalAllocated).toBe('200.0000');

    const settled = domain.computeBillPostSettlementState({
      bill: billOpen,
      deltaPaid: '200.0000'
    });
    expect(settled.status).toBe('PARTIALLY_PAID');
    expect(settled.balanceDue).toBe('300.0000');
  });

  test('computes AP aging buckets, supplier statements, and AP-to-GL reconciliation', () => {
    const aging = domain.buildApAgingReport({
      asOfDate: '2026-12-17',
      bills: [
        {
          supplier_id: 's1',
          supplier_code: 'SUP01',
          supplier_name: 'Atlas Industrial',
          due_date: '2026-12-25',
          balance_due: '200.0000'
        },
        {
          supplier_id: 's1',
          supplier_code: 'SUP01',
          supplier_name: 'Atlas Industrial',
          due_date: '2026-11-10',
          balance_due: '350.0000'
        }
      ],
      unappliedPayments: [{ supplier_id: 's1', unapplied_amount: '50.0000' }]
    });
    expect(aging.totals.current).toBe('200.0000');
    expect(aging.totals.bucket2).toBe('350.0000');
    expect(aging.totals.netPayable).toBe('500.0000');

    const recon = domain.buildApSubledgerToGlReconciliation({
      asOfDate: '2026-12-17',
      controlAccountSummary: {
        account_id: 'acct-ap',
        account_code: '2000-AP',
        name: 'Accounts Payable Control',
        functional_debit: '50.0000',
        functional_credit: '550.0000'
      },
      openBills: [
        { balance_due: '200.0000', exchange_rate: '1' },
        { balance_due: '350.0000', exchange_rate: '1' }
      ],
      unappliedPayments: [{ unapplied_amount: '50.0000', exchange_rate: '1' }]
    });
    expect(recon.netSubledgerPayables).toBe('500.0000');
    expect(recon.glControlNetBalance).toBe('500.0000');
    expect(recon.variance).toBe('0.0000');
    expect(recon.reconciled).toBe(true);
  });
});
