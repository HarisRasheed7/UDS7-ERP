'use strict';

const domain = require('../../../server/src/modules/crm/domain');

describe('Phase 28 CRM Domain Engines', () => {
  test('detects duplicate emails/phones across shared customers and active leads without duplicate customer creation', () => {
    expect(domain.normalizeEmail(' Alice@Example.COM ')).toBe('alice@example.com');
    expect(domain.normalizePhone('+1 (555) 123-4567')).toBe('15551234567');

    const dups = domain.findIdentityDuplicates({
      candidate: { email: 'SALES@ACME.TEST', phone: '555-888-9999', companyName: 'Acme Corp' },
      existingCustomers: [
        {
          id: 'c1',
          customer_code: 'CUS-01',
          name: 'Acme Corp',
          email: 'sales@acme.test',
          phone: ''
        }
      ],
      existingLeads: []
    });
    expect(dups.hasDuplicate).toBe(true);
    expect(dups.matchedCustomers[0].reasons).toContain('EMAIL');

    expect(() =>
      domain.assertLeadCreationNoDuplicate({ duplicates: dups, allowDuplicateWarningBypass: false })
    ).toThrow(/already exists/);

    const strategy = domain.resolveConversionCustomerStrategy({
      lead: { id: 'l1', lead_number: 'LD-000001', status: 'QUALIFIED', linked_customer_id: null },
      matchedCustomers: dups.matchedCustomers
    });
    expect(strategy.mode).toBe('LINK_EXISTING');
    expect(strategy.customerId).toBe('c1');
  });

  test('computes weighted opportunity forecasts, stage rules, quotation eligibility, and ownership transfer permission', () => {
    const stageState = domain.resolveOpportunityStageState({ stage: 'NEGOTIATION' });
    expect(stageState.probabilityPct).toBe('75.0000');

    const forecast = domain.computeWeightedForecast('10000.00', stageState.probabilityPct);
    expect(forecast.weightedAmount).toBe('7500.0000');

    expect(() => domain.resolveOpportunityStageState({ stage: 'LOST', lossReason: '' })).toThrow(
      /lossReason/
    );

    expect(() =>
      domain.assertOpportunityEligibleForQuotation({
        opportunity_number: 'OPP-000001',
        status: 'LOST',
        stage: 'LOST',
        customer_id: 'c1'
      })
    ).toThrow(/Lost opportunity/);

    expect(() =>
      domain.assertOwnershipTransferAllowed({
        hasAssignPermission: false,
        actorUserId: 'u1',
        currentOwnerId: 'u1',
        newOwnerId: 'u2'
      })
    ).toThrow(/crm\.opportunity\.assign/);
  });

  test('enforces DNC / opt-out consent controls and commercial activity transition guards', () => {
    expect(() =>
      domain.assertOutreachPermitted({
        target: { do_not_contact: true, consent_email: true },
        channel: 'EMAIL',
        hasPrivacyOverride: false
      })
    ).toThrow(/Do-Not-Contact/);

    expect(() =>
      domain.assertCampaignSegmentEligibility({
        segment: { status: 'ACTIVE', segment_type: 'CAMPAIGN' },
        memberTarget: { do_not_contact: false, consent_email: false, consent_sms: false },
        hasPrivacyOverride: false
      })
    ).toThrow(/opted out/);

    expect(() => domain.assertActivityHasTarget({})).toThrow(/at least one entity/);

    expect(() =>
      domain.assertActivityTransitionAllowed({ status: 'COMPLETED' }, 'COMPLETED')
    ).toThrow(/already completed/);
  });
});
