'use strict';

const { BusinessRuleError } = require('../../../utils/errors');

function assertActivityHasTarget({ leadId, customerId, contactId, opportunityId }) {
  if (!leadId && !customerId && !contactId && !opportunityId) {
    throw new BusinessRuleError(
      'CRM activity must link to at least one entity (leadId, customerId, contactId, or opportunityId).'
    );
  }
}

function assertActivityTransitionAllowed(activity, nextStatus) {
  if (!activity) {
    throw new BusinessRuleError('CRM activity not found.');
  }
  if (activity.status === 'COMPLETED' && nextStatus === 'COMPLETED') {
    throw new BusinessRuleError('CRM activity is already completed.');
  }
  if (activity.status === 'CANCELLED') {
    throw new BusinessRuleError('Cancelled CRM activity cannot be transitioned.');
  }
}

module.exports = {
  assertActivityHasTarget,
  assertActivityTransitionAllowed
};
