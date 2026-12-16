'use strict';

const domain = require('../../../server/src/modules/ar/domain');

describe('Phase 30 Accounts Receivable & Collections Domain Engine', () => {
  test('computes AR invoice totals, due dates, credit limit guards, and balanced GL lines', () => {
    const due = domain.computeDueDate({ invoiceDate: '2026-12-01', dueDays: 30 });
    expect(due).toBe('2026-12-31');

    const calc = domain.buildCalculatedInvoiceLines([
      {
        description: 'ERP License',
        quantity: '2',
        unitPrice: '150.00',
        discountAmount: '25.00',
        taxAmount: '27.50'
      }
    ]);
    expect(calc.subtotalAmount).toBe('300.0000');
    expect(calc.discountAmount).toBe('25.0000');
    expect(calc.taxAmount).toBe('27.5000');
    expect(calc.totalAmount).toBe('302.5000');

    expect(() =>
      domain.assertCustomerCreditLimit({
        customer: { name: 'Acme Ltd', status: 'ACTIVE', credit_limit: '500.0000' },
        currentOpenBalance: '300.0000',
        newInvoiceAmount: '250.0000',
        enforceCreditLimit: true
      })
    ).toThrow(/credit limit/);

    const glLines = domain.buildInvoicePostingGlLines({
      invoice: { invoice_number: 'ARI-000001', total_amount: '302.5000', tax_amount: '27.5000' },
      lines: [{ line_total: '302.5000', tax_amount: '27.5000' }],
      controlSettings: {
        receivables_control_account_id: 'acct-ar',
        revenue_account_id: 'acct-rev',
        tax_payable_account_id: 'acct-tax'
      }
    });
    expect(glLines).toHaveLength(3);
    expect(glLines[0].debitAmount).toBe('302.5000');
    expect(glLines[1].creditAmount).toBe('275.0000');
    expect(glLines[2].creditAmount).toBe('27.5000');
  });

  test('validates partial payment allocations, over-allocation guards, and settlement transitions', () => {
    const inv1 = {
      id: 'inv-1',
      invoice_number: 'ARI-000001',
      customer_id: 'cust-1',
      currency_code: 'USD',
      exchange_rate: '1.00000000',
      total_amount: '500.0000',
      paid_amount: '0.0000',
      credited_amount: '0.0000',
      written_off_amount: '0.0000',
      balance_due: '500.0000',
      status: 'POSTED'
    };
    const inv2 = {
      id: 'inv-2',
      invoice_number: 'ARI-000002',
      customer_id: 'cust-2',
      currency_code: 'USD',
      total_amount: '100.0000',
      balance_due: '100.0000',
      status: 'POSTED'
    };

    const receipt = {
      id: 'rec-1',
      receipt_number: 'ARR-000001',
      customer_id: 'cust-1',
      currency_code: 'USD',
      total_amount: '300.0000',
      unapplied_amount: '300.0000',
      payment_method: 'WIRE'
    };

    const validated = domain.validateReceiptAllocations({
      receipt,
      allocations: [{ invoiceId: 'inv-1', allocatedAmount: '200.00' }],
      invoicesById: new Map([['inv-1', inv1]])
    });
    expect(validated.totalAllocated).toBe('200.0000');

    const partial = domain.computeInvoicePostSettlementState({
      invoice: inv1,
      deltaPaid: '200.0000'
    });
    expect(partial.status).toBe('PARTIALLY_PAID');
    expect(partial.balanceDue).toBe('300.0000');

    expect(() =>
      domain.validateReceiptAllocations({
        receipt,
        allocations: [{ invoiceId: 'inv-2', allocatedAmount: '50.00' }],
        invoicesById: new Map([['inv-2', inv2]])
      })
    ).toThrow(/different customer/);

    expect(() =>
      domain.validateReceiptAllocations({
        receipt,
        allocations: [{ invoiceId: 'inv-1', allocatedAmount: '450.00' }],
        invoicesById: new Map([['inv-1', inv1]])
      })
    ).toThrow(/exceed unapplied receipt balance/);
  });

  test('enforces credit/write-off SoD, aging buckets, statements, and AR-to-GL reconciliation', () => {
    expect(() =>
      domain.assertCreditMakerCheckerSoD({ actorUserId: 'u1', creatorUserId: 'u1' })
    ).toThrow(/Segregation of Duties/);

    const woGl = domain.buildCreditNoteGlLines({
      creditNote: {
        document_type: 'WRITE_OFF',
        credit_number: 'ARWO-000001',
        net_amount: '75.0000',
        tax_amount: '0.0000',
        total_amount: '75.0000'
      },
      controlSettings: {
        receivables_control_account_id: 'acct-ar',
        writeoff_expense_account_id: 'acct-bad-debt'
      }
    });
    expect(woGl[0].accountId).toBe('acct-bad-debt');
    expect(woGl[0].debitAmount).toBe('75.0000');
    expect(woGl[1].creditAmount).toBe('75.0000');

    const aging = domain.buildArAgingReport({
      asOfDate: '2026-12-16',
      invoices: [
        {
          customer_id: 'c1',
          customer_code: 'C01',
          customer_name: 'Alpha Corp',
          due_date: '2026-12-20',
          balance_due: '100.0000'
        },
        {
          customer_id: 'c1',
          customer_code: 'C01',
          customer_name: 'Alpha Corp',
          due_date: '2026-11-01',
          balance_due: '250.0000'
        }
      ],
      unappliedReceipts: [{ customer_id: 'c1', unapplied_amount: '50.0000' }]
    });
    expect(aging.totals.current).toBe('100.0000');
    expect(aging.totals.bucket2).toBe('250.0000');
    expect(aging.totals.netReceivable).toBe('300.0000');

    const recon = domain.buildSubledgerToGlReconciliation({
      asOfDate: '2026-12-16',
      controlAccountSummary: {
        account_id: 'acct-ar',
        account_code: '1200',
        name: 'Accounts Receivable Control',
        functional_debit: '350.0000',
        functional_credit: '50.0000'
      },
      openInvoices: [
        { balance_due: '100.0000', exchange_rate: '1' },
        { balance_due: '250.0000', exchange_rate: '1' }
      ],
      unappliedReceipts: [{ unapplied_amount: '50.0000', exchange_rate: '1' }]
    });
    expect(recon.netSubledgerReceivables).toBe('300.0000');
    expect(recon.glControlNetBalance).toBe('300.0000');
    expect(recon.variance).toBe('0.0000');
    expect(recon.reconciled).toBe(true);
  });
});
