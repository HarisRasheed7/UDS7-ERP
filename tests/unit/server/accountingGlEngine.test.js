'use strict';

const domain = require('../../../server/src/modules/accounting/domain');

describe('Phase 29 Accounting Core & General Ledger Domain Engine', () => {
  test('validates COA posting controls, fiscal period date boundaries, and permanent lock rules', () => {
    expect(domain.resolveNormalBalance('ASSET')).toBe('DEBIT');
    expect(domain.resolveNormalBalance('REVENUE')).toBe('CREDIT');

    expect(() =>
      domain.assertAccountPostable({
        account_code: '1000-HDR',
        name: 'Current Assets Header',
        status: 'ACTIVE',
        allow_direct_posting: false
      })
    ).toThrow(/direct posting/);

    expect(() =>
      domain.assertPeriodOpenForPosting(
        {
          period_code: '2026-11',
          status: 'SOFT_CLOSED',
          start_date: '2026-11-01',
          end_date: '2026-11-30'
        },
        '2026-11-15'
      )
    ).toThrow(/SOFT_CLOSED/);

    expect(() =>
      domain.assertPeriodTransitionAllowed({ period_code: '2026-11', status: 'LOCKED' }, 'OPEN')
    ).toThrow(/LOCKED/);
  });

  test('validates balanced double-entry journals, FX currency conversion, reversals, and SoD', () => {
    const rate = domain.resolveExchangeRate({
      currencyCode: 'EUR',
      functionalCurrency: 'USD',
      storedRate: { rate: '1.25000000' }
    });
    expect(rate).toBe('1.25000000');

    const validated = domain.buildValidatedJournalLines({
      exchangeRate: rate,
      lines: [
        { accountId: 'a1', debitAmount: '100.00', creditAmount: '0' },
        { accountId: 'a2', debitAmount: '0', creditAmount: '100.00' }
      ]
    });
    expect(validated.totalDebit).toBe('100.0000');
    expect(validated.functionalTotalDebit).toBe('125.0000');
    expect(validated.functionalTotalCredit).toBe('125.0000');

    expect(() =>
      domain.buildValidatedJournalLines({
        exchangeRate: '1.00000000',
        lines: [
          { accountId: 'a1', debitAmount: '100.00', creditAmount: '0' },
          { accountId: 'a2', debitAmount: '0', creditAmount: '95.00' }
        ]
      })
    ).toThrow(/unbalanced/);

    const revLines = domain.buildReversalLines([
      {
        line_number: 1,
        account_id: 'a1',
        debit_amount: '100.0000',
        credit_amount: '0.0000',
        functional_debit: '125.0000',
        functional_credit: '0.0000'
      },
      {
        line_number: 2,
        account_id: 'a2',
        debit_amount: '0.0000',
        credit_amount: '100.0000',
        functional_debit: '0.0000',
        functional_credit: '125.0000'
      }
    ]);
    expect(revLines[0].creditAmount).toBe('100.0000');
    expect(revLines[0].functionalCredit).toBe('125.0000');
    expect(revLines[1].debitAmount).toBe('100.0000');

    expect(() =>
      domain.assertJournalMakerCheckerSoD({ actorUserId: 'u1', creatorUserId: 'u1' })
    ).toThrow(/Segregation of Duties/);
  });

  test('builds balanced posting-rule lines and deterministic Trial Balance summaries', () => {
    const ruleLines = domain.buildLinesFromPostingRule({
      rule: {
        rule_code: 'SALE_INV',
        debit_account_id: 'acct-ar',
        credit_account_id: 'acct-rev',
        tax_account_id: 'acct-tax'
      },
      netAmount: '200.00',
      taxAmount: '20.00'
    });
    expect(ruleLines).toHaveLength(3);
    expect(ruleLines[0].debitAmount).toBe('220.0000');
    expect(ruleLines[1].creditAmount).toBe('200.0000');
    expect(ruleLines[2].creditAmount).toBe('20.0000');

    const tb = domain.buildTrialBalanceSummary([
      {
        account_id: 'acct-ar',
        account_code: '1100',
        name: 'Accounts Receivable',
        account_type: 'ASSET',
        normal_balance: 'DEBIT',
        functional_debit: '220.0000',
        functional_credit: '0.0000'
      },
      {
        account_id: 'acct-rev',
        account_code: '4000',
        name: 'Sales Revenue',
        account_type: 'REVENUE',
        normal_balance: 'CREDIT',
        functional_debit: '0.0000',
        functional_credit: '200.0000'
      },
      {
        account_id: 'acct-tax',
        account_code: '2200',
        name: 'Sales Tax Payable',
        account_type: 'LIABILITY',
        normal_balance: 'CREDIT',
        functional_debit: '0.0000',
        functional_credit: '20.0000'
      }
    ]);
    expect(tb.balanced).toBe(true);
    expect(tb.grandTotalDebit).toBe('220.0000');
    expect(tb.grandTotalCredit).toBe('220.0000');
    expect(tb.rows[1].netBalance).toBe('200.0000');
  });
});
