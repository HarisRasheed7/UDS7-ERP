'use strict';

const domain = require('../../../server/src/modules/banking/domain');

describe('Phase 32 Banking Treasury, Instruments & Reconciliation Unit Tests', () => {
  test('enforces GL ASSET validation, masked account identifiers, instrument transitions, and Maker-Checker SoD', () => {
    expect(domain.maskBankIdentifier('123456789012')).toBe('********9012');
    expect(() =>
      domain.assertGlAccountValidForBanking({
        account_code: '4000',
        account_type: 'REVENUE',
        status: 'ACTIVE'
      })
    ).toThrow(/ASSET/i);

    domain.assertInstrumentTransitionAllowed(
      { status: 'ISSUED', instrument_code: 'INST-1' },
      'PRESENTED'
    );
    expect(() =>
      domain.assertInstrumentTransitionAllowed(
        { status: 'CLEARED', instrument_code: 'INST-1' },
        'BOUNCED'
      )
    ).toThrow(/cannot transition/i);

    expect(() =>
      domain.assertTxMakerCheckerSoD({ actorUserId: 'u1', creatorUserId: 'u1' })
    ).toThrow(/SOD_BANKING_TX_MAKER_CHECKER/);
    expect(() =>
      domain.assertTransferMakerCheckerSoD({ actorUserId: 'u2', creatorUserId: 'u2' })
    ).toThrow(/SOD_BANKING_TRANSFER_MAKER_CHECKER/);
  });

  test('builds balanced GL lines for bank deposits, withdrawals, and internal transfers with fees', () => {
    const fromBank = { account_name: 'Operating Bank', gl_account_id: 'gl-bank-1' };
    const toBank = { account_name: 'Petty Cash', gl_account_id: 'gl-cash-2' };

    const depositLines = domain.buildBankTxGlLines({
      bankAccount: fromBank,
      offsetGlAccountId: 'gl-clearing',
      direction: 'INFLOW',
      amount: '500.00',
      description: 'Batch settlement'
    });
    expect(depositLines).toEqual([
      {
        accountId: 'gl-bank-1',
        debitAmount: '500.0000',
        creditAmount: '0.0000',
        description: 'Operating Bank: Batch settlement'
      },
      {
        accountId: 'gl-clearing',
        debitAmount: '0.0000',
        creditAmount: '500.0000',
        description: 'Batch settlement'
      }
    ]);

    const transfer = domain.buildBankTransferGlLines({
      fromBankAccount: fromBank,
      toBankAccount: toBank,
      amount: '200.00',
      feeAmount: '5.00',
      feeGlAccountId: 'gl-fee',
      referenceNumber: 'TRF-1'
    });
    expect(transfer.totalOutflow).toBe('205.0000');
    expect(transfer.lines).toHaveLength(3);
    expect(transfer.lines[2].creditAmount).toBe('205.0000');
  });

  test('computes statement auto-matching and CPA bank reconciliation variance with timing differences and fees', () => {
    const acct = { opening_balance: '0.0000', book_balance: '1050.0000' };
    const stmt = { period_end_date: '2026-12-18', closing_balance: '975.0000' };

    const lines = [
      {
        id: 'sl-1',
        line_number: 1,
        tx_date: '2026-12-15',
        reference: 'DEP-1',
        direction: 'CREDIT',
        amount: '1000.0000',
        signed_amount: '1000.0000',
        match_status: 'MATCHED',
        matched_bank_tx_id: 'tx-1'
      },
      {
        id: 'sl-2',
        line_number: 2,
        tx_date: '2026-12-18',
        reference: 'FEE-12',
        direction: 'DEBIT',
        amount: '25.0000',
        signed_amount: '-25.0000',
        match_status: 'UNMATCHED',
        matched_bank_tx_id: null
      }
    ];

    const txs = [
      {
        id: 'tx-1',
        tx_date: '2026-12-15',
        direction: 'INFLOW',
        amount: '1000.0000',
        reference_number: 'DEP-1',
        status: 'POSTED',
        is_reconciled: false
      },
      {
        id: 'tx-2',
        tx_date: '2026-12-17',
        direction: 'INFLOW',
        amount: '200.0000',
        reference_number: 'IN-TRANSIT',
        status: 'POSTED',
        is_reconciled: false
      },
      {
        id: 'tx-3',
        tx_date: '2026-12-17',
        direction: 'OUTFLOW',
        amount: '150.0000',
        reference_number: 'CHK-UNPRESENTED',
        status: 'POSTED',
        is_reconciled: false
      }
    ];

    const matchedCandidate = domain.findAutoMatchCandidate(
      { tx_date: '2026-12-17', reference: 'IN-TRANSIT', direction: 'CREDIT', amount: '200.0000' },
      txs
    );
    expect(matchedCandidate?.id).toBe('tx-2');

    // Before booking $25 bank fee: statement 975 + transit 200 - unpresented 150 = 1025 vs book 1050 => -25 variance
    const beforeFee = domain.computeBankReconciliationSummary({
      bankAccount: acct,
      statement: stmt,
      statementLines: lines,
      unreconciledPostedTxs: txs
    });
    expect(beforeFee.unreconciledBookInflows).toBe('200.0000');
    expect(beforeFee.unreconciledBookOutflows).toBe('150.0000');
    expect(beforeFee.differenceAmount).toBe('-25.0000');
    expect(beforeFee.reconciled).toBe(false);

    // After booking & matching $25 fee (book reduces from 1050 to 1025): variance becomes 0.0000
    const afterFee = domain.computeBankReconciliationSummary({
      bankAccount: { opening_balance: '0.0000', book_balance: '1025.0000' },
      statement: stmt,
      statementLines: [
        lines[0],
        {
          ...lines[1],
          match_status: 'FEE_OR_INTEREST',
          matched_bank_tx_id: 'tx-4',
          adjustment_bank_tx_id: 'tx-4'
        }
      ],
      unreconciledPostedTxs: [
        ...txs,
        {
          id: 'tx-4',
          tx_date: '2026-12-18',
          direction: 'OUTFLOW',
          amount: '25.0000',
          status: 'POSTED',
          is_reconciled: false
        }
      ]
    });
    expect(afterFee.differenceAmount).toBe('0.0000');
    expect(afterFee.reconciled).toBe(true);
  });
});
