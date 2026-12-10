'use strict';

const domain = require('../../../server/src/modules/suppliers/domain/engine');

describe('Phase 24 Supplier Management Domain Engine', () => {
  test('enforces restricted financial write authorization and masks restricted fields for unauthorized readers', () => {
    expect(() =>
      domain.assertRestrictedFinancialWriteAllowed({ riskTier: 'HIGH' }, false)
    ).not.toThrow();

    expect(() =>
      domain.assertRestrictedFinancialWriteAllowed(
        { iban: 'GB29NWBK60161331926819', bankAccountNumber: '12345678' },
        false
      )
    ).toThrow(/Missing suppliers\.financial\.manage/);

    const govRow = {
      id: 'g-1',
      supplier_id: 's-1',
      onboarding_status: 'APPROVED',
      risk_tier: 'LOW',
      credit_limit: '25000.0000',
      credit_hold: false,
      bank_name: 'Atlas Bank',
      bank_account_name: 'Supplier Co',
      bank_account_number: '99887766',
      bank_routing_code: '021000021',
      iban: 'US99ATLAS99887766',
      swift_code: 'ATLAUS33',
      withholding_tax_rate_pct: '5.0000',
      tax_exempt: false,
      version: 2,
      updated_at: '2026-12-10T00:00:00.000Z'
    };

    const redacted = domain.serializeSupplierGovernanceProfile(govRow, { canViewFinancial: false });
    expect(redacted.restrictedFieldsRedacted).toBe(true);
    expect(redacted.iban).toBeUndefined();
    expect(redacted.bankAccountNumber).toBeUndefined();
    expect(redacted.creditLimit).toBeUndefined();

    const full = domain.serializeSupplierGovernanceProfile(govRow, { canViewFinancial: true });
    expect(full.restrictedFieldsRedacted).toBe(false);
    expect(full.iban).toBe('US99ATLAS99887766');
    expect(full.creditLimit).toBe('25000.0000');
  });

  test('enforces SoD approval block and purchasing eligibility holds/suspensions', () => {
    expect(() =>
      domain.assertSupplierApprovalSoD({
        actorUserId: 'u-1',
        creatorUserId: 'u-1',
        actionLabel: 'approve'
      })
    ).toThrow(/Segregation of Duties violation/);

    expect(() =>
      domain.assertSupplierEligibleForPurchasing(
        { supplier_code: 'SUP-1', status: 'ACTIVE' },
        { onboarding_status: 'APPROVED', credit_hold: true, hold_reason: 'Audit review' }
      )
    ).toThrow(/CREDIT HOLD: Audit review/);

    expect(() =>
      domain.assertSupplierEligibleForPurchasing(
        { supplier_code: 'SUP-1', status: 'ACTIVE' },
        { onboarding_status: 'SUSPENDED', credit_hold: false }
      )
    ).toThrow(/SUSPENDED/);

    expect(() =>
      domain.assertSupplierEligibleForPurchasing(
        { supplier_code: 'SUP-1', status: 'ACTIVE' },
        { onboarding_status: 'APPROVED', credit_hold: false }
      )
    ).not.toThrow();
  });

  test('computes exact weighted performance review scores and live procurement KPI rates', () => {
    const score = domain.computeWeightedOverallScore({
      onTimeScore: '90',
      qualityScore: '80',
      costScore: '100',
      responsivenessScore: '70'
    });
    // 90*0.3 + 80*0.3 + 100*0.2 + 70*0.2 = 27 + 24 + 20 + 14 = 85.00
    expect(score).toBe('85.00');

    const kpi = domain.computeLiveProcurementMetrics({
      total_orders: 4,
      total_spend: '1200.0000',
      open_commitment_amount: '300.0000',
      pending_ap_count: 2,
      pending_ap_amount: '900.0000',
      total_receipts: 4,
      on_time_receipts: 3,
      total_received_qty: '20.0000',
      total_accepted_qty: '18.0000',
      total_rejected_qty: '2.0000',
      total_returned_qty: '3.0000'
    });
    expect(kpi.rejectionRatePct).toBe('10.00');
    expect(kpi.returnRatePct).toBe('16.67');
    expect(kpi.onTimeDeliveryRatePct).toBe('75.00');
    expect(kpi.pendingApCount).toBe(2);
  });
});
