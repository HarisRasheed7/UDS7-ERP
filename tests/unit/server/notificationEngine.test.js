'use strict';

describe('Phase 18 Notification Templates, Redaction, Deduplication, Preferences & Retry Engine', () => {
  let templates;
  let engine;
  let channelRegistry;

  beforeAll(async () => {
    templates = await import('../../../server/src/modules/notifications/domain/templates.js');
    engine = await import('../../../server/src/modules/notifications/domain/engine.js');
    channelRegistry =
      await import('../../../server/src/modules/notifications/infrastructure/providers/channelRegistry.js');
  });

  it('renders templates safely with HTML escaping, blocks prototype paths/unsafe action URLs, and masks sensitive external summaries', () => {
    expect(
      templates.renderTemplateString('Order {{doc.number}} by {{user}}', {
        doc: { number: 'PO-1042' },
        user: '<script>alert(1)</script>'
      })
    ).toBe('Order PO-1042 by &lt;script&gt;alert(1)&lt;/script&gt;');

    expect(() => templates.renderTemplateString('Bad {{__proto__.polluted}}', {})).toThrow(
      /Unsafe template variable/i
    );

    expect(() => templates.sanitizeNotificationActionUrl('javascript:alert(1)')).toThrow();
    expect(() => templates.sanitizeNotificationActionUrl('/approve?token=abc')).toThrow();
    expect(templates.sanitizeNotificationActionUrl('/workflows')).toBe('/workflows');

    const maskedHigh = templates.buildSafeExternalSummary({
      title: 'Payroll Net Pay $45,200.00 Approved',
      summary: 'Employee John Doe net salary $45,200.00 disbursed',
      sensitivityLevel: 'HIGH',
      actionUrl: '/workflows'
    });
    expect(maskedHigh).not.toContain('45,200');
    expect(maskedHigh).not.toContain('John Doe');
    expect(maskedHigh).toContain('/workflows');
  });

  it('builds deterministic cooldown dedup keys, respects quiet hours, and never suppresses mandatory compliance alerts', () => {
    const fixedNow = new Date('2026-12-06T23:30:00Z');
    const key1 = engine.buildDedupKey({
      eventType: 'inventory.low_stock',
      entityType: 'PRODUCT',
      entityId: '11111111-1111-4111-8111-111111111111',
      cooldownSeconds: 3600,
      nowMs: fixedNow.getTime()
    });
    const key2 = engine.buildDedupKey({
      eventType: 'inventory.low_stock',
      entityType: 'PRODUCT',
      entityId: '11111111-1111-4111-8111-111111111111',
      cooldownSeconds: 3600,
      nowMs: fixedNow.getTime() + 60000
    });
    expect(key1).toBe(key2);

    const prefs = [
      {
        category: 'APPROVALS',
        channel: 'IN_APP',
        is_enabled: false,
        quiet_hours_start: null,
        quiet_hours_end: null
      },
      {
        category: 'APPROVALS',
        channel: 'EMAIL',
        is_enabled: true,
        quiet_hours_start: '22:00',
        quiet_hours_end: '07:00'
      }
    ];

    const optionalPlan = engine.resolveRecipientChannelPlan({
      requestedChannels: ['IN_APP', 'EMAIL'],
      userPreferences: prefs,
      category: 'APPROVALS',
      priority: 'NORMAL',
      isMandatory: false,
      nowDate: fixedNow
    });
    expect(optionalPlan.find((p) => p.channel === 'IN_APP').action).toBe('SUPPRESS');
    expect(optionalPlan.find((p) => p.channel === 'EMAIL').action).toBe('DELAY_QUIET_HOURS');

    const mandatoryPlan = engine.resolveRecipientChannelPlan({
      requestedChannels: ['IN_APP', 'EMAIL'],
      userPreferences: prefs,
      category: 'APPROVALS',
      priority: 'CRITICAL',
      isMandatory: true,
      nowDate: fixedNow
    });
    expect(mandatoryPlan.every((p) => p.action === 'DELIVER')).toBe(true);
  });

  it('schedules transient exponential backoff, transitions exhausted/permanent errors to DEAD_LETTER, and marks unconfigured external channels cleanly', async () => {
    const t1 = engine.computeDeliveryFailureTransition({
      attemptCount: 0,
      maxAttempts: 3,
      error: new Error('SMTP connection timeout'),
      nowDate: new Date('2026-12-06T00:00:00Z')
    });
    expect(t1.status).toBe('FAILED');
    expect(t1.failureCategory).toBe('TRANSIENT');
    expect(t1.nextRetryAt).toBe('2026-12-06T00:01:00.000Z');

    const tDead = engine.computeDeliveryFailureTransition({
      attemptCount: 2,
      maxAttempts: 3,
      error: new Error('SMTP connection timeout')
    });
    expect(tDead.status).toBe('DEAD_LETTER');

    const tPerm = engine.computeDeliveryFailureTransition({
      attemptCount: 0,
      maxAttempts: 5,
      error: new Error('Invalid email address bounced permanently')
    });
    expect(tPerm.status).toBe('DEAD_LETTER');
    expect(tPerm.failureCategory).toBe('PERMANENT');

    const registry = channelRegistry.createNotificationChannelRegistry();
    const smsRes = await registry.deliverViaChannel('SMS', { title: 'Hi' });
    expect(smsRes.status).toBe('SKIPPED_UNCONFIGURED');
    const inAppRes = await registry.deliverViaChannel('IN_APP', {
      notificationId: '11111111-1111-4111-8111-111111111111',
      recipientId: '22222222-2222-4222-8222-222222222222'
    });
    expect(inAppRes.status).toBe('DELIVERED');
  });
});
