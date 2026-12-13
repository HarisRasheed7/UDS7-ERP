'use strict';

const { ERROR_CODES, HTTP_STATUS } = require('@platform/shared');
const { AppError, BusinessRuleError } = require('../../../utils/errors');

/**
 * Enforces communication consent and Do-Not-Contact suppression rules fail-closed.
 */
function assertOutreachPermitted({ target, channel = 'EMAIL', hasPrivacyOverride = false }) {
  if (!target) return;

  if (target.do_not_contact && !hasPrivacyOverride) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message:
        'Target has Do-Not-Contact privacy suppression enabled (crm.privacy.override required).'
    });
  }

  if (channel === 'EMAIL' && target.consent_email === false && !hasPrivacyOverride) {
    throw new BusinessRuleError(
      'Outbound email blocked: target has opted out of email communications.'
    );
  }

  if (channel === 'SMS' && target.consent_sms === false && !hasPrivacyOverride) {
    throw new BusinessRuleError(
      'Outbound SMS blocked: target has not opted in to SMS communications.'
    );
  }
}

function assertCampaignSegmentEligibility({ segment, memberTarget, hasPrivacyOverride = false }) {
  if (!segment || segment.status !== 'ACTIVE') {
    throw new BusinessRuleError('Target CRM segment must be ACTIVE before adding members.');
  }

  if (segment.segment_type === 'CAMPAIGN' && memberTarget) {
    if (memberTarget.do_not_contact && !hasPrivacyOverride) {
      throw new BusinessRuleError(
        'Cannot enroll member with Do-Not-Contact suppression into a campaign segment.'
      );
    }
    if (
      memberTarget.consent_email === false &&
      memberTarget.consent_sms === false &&
      !hasPrivacyOverride
    ) {
      throw new BusinessRuleError(
        'Cannot enroll member with all marketing channels opted out into a campaign segment.'
      );
    }
  }
}

module.exports = {
  assertOutreachPermitted,
  assertCampaignSegmentEligibility
};
