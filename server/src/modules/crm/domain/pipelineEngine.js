'use strict';

const { ERROR_CODES, HTTP_STATUS, toDecimal, formatMoney } = require('@platform/shared');
const { AppError, BusinessRuleError } = require('../../../utils/errors');

const STAGE_DEFAULT_PROBABILITY = Object.freeze({
  QUALIFICATION: '20.0000',
  PROPOSAL: '50.0000',
  NEGOTIATION: '75.0000',
  WON: '100.0000',
  LOST: '0.0000'
});

function resolveOpportunityStageState({
  stage = 'QUALIFICATION',
  probabilityPct = null,
  lossReason = null
}) {
  const defaultProb = STAGE_DEFAULT_PROBABILITY[stage];
  if (!defaultProb) {
    throw new BusinessRuleError(`Unsupported opportunity stage "${stage}".`);
  }

  if (stage === 'LOST' && (!lossReason || String(lossReason).trim().length < 2)) {
    throw new BusinessRuleError('Closing an opportunity as LOST requires a lossReason.');
  }

  let status = 'OPEN';
  let effectiveProb =
    probabilityPct !== undefined && probabilityPct !== null ? probabilityPct : defaultProb;

  if (stage === 'WON') {
    status = 'WON';
    effectiveProb = '100.0000';
  } else if (stage === 'LOST') {
    status = 'LOST';
    effectiveProb = '0.0000';
  }

  return {
    stage,
    status,
    probabilityPct: toDecimal(effectiveProb).toFixed(4)
  };
}

function computeWeightedForecast(expectedAmount, probabilityPct) {
  const amount = toDecimal(expectedAmount || '0');
  const prob = toDecimal(probabilityPct || '0');
  if (amount.lt(0)) {
    throw new BusinessRuleError('Expected opportunity amount cannot be negative.');
  }
  if (prob.lt(0) || prob.gt(100)) {
    throw new BusinessRuleError('Probability percentage must be between 0 and 100.');
  }
  return {
    expectedAmount: formatMoney(amount),
    probabilityPct: prob.toFixed(4),
    weightedAmount: formatMoney(amount.times(prob).dividedBy(100))
  };
}

function assertOpportunityEditable(opportunity) {
  if (!opportunity) {
    throw new BusinessRuleError('Opportunity record is missing.');
  }
  if (opportunity.status === 'WON' || opportunity.status === 'LOST') {
    throw new BusinessRuleError(
      `Closed opportunity "${opportunity.opportunity_number}" (${opportunity.status}) cannot be modified.`
    );
  }
}

function assertOpportunityEligibleForQuotation(opportunity) {
  if (opportunity.status === 'LOST' || opportunity.stage === 'LOST') {
    throw new BusinessRuleError(
      `Lost opportunity "${opportunity.opportunity_number}" cannot be converted to a sales quotation.`
    );
  }
  if (opportunity.sales_quotation_id) {
    throw new BusinessRuleError(
      `Opportunity "${opportunity.opportunity_number}" is already linked to a sales quotation.`
    );
  }
  if (!opportunity.customer_id) {
    throw new BusinessRuleError(
      `Opportunity "${opportunity.opportunity_number}" requires a linked customer before quotation handoff.`
    );
  }
}

function assertOwnershipTransferAllowed({
  hasAssignPermission,
  actorUserId,
  currentOwnerId,
  newOwnerId
}) {
  if (!hasAssignPermission) {
    throw new AppError({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message: 'Missing crm.opportunity.assign permission to transfer ownership.'
    });
  }
  if (!newOwnerId) {
    throw new BusinessRuleError('New ownerUserId is required for ownership transfer.');
  }
  if (currentOwnerId && currentOwnerId === newOwnerId && actorUserId === newOwnerId) {
    throw new BusinessRuleError('Record is already assigned to the specified owner.');
  }
}

module.exports = {
  STAGE_DEFAULT_PROBABILITY,
  resolveOpportunityStageState,
  computeWeightedForecast,
  assertOpportunityEditable,
  assertOpportunityEligibleForQuotation,
  assertOwnershipTransferAllowed
};
