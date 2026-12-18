'use strict';

const { ERROR_CODES } = require('@platform/shared');
const { BusinessRuleError, ForbiddenError } = require('../../../utils/errors');

function maskBankIdentifier(rawValue, visibleTail = 4) {
  if (!rawValue) return null;
  const cleaned = String(rawValue).replace(/\s+/g, '');
  if (!cleaned) return null;
  if (cleaned.length <= visibleTail) return `****${cleaned}`;
  const maskedLen = Math.max(4, cleaned.length - visibleTail);
  return `${'*'.repeat(Math.min(maskedLen, 12))}${cleaned.slice(-visibleTail)}`;
}

function assertGlAccountValidForBanking(glAccount) {
  if (!glAccount) {
    throw new BusinessRuleError('Referenced General Ledger account does not exist.');
  }
  const codeLabel = glAccount.account_code || glAccount.code || glAccount.id;
  const active = glAccount.status ? glAccount.status === 'ACTIVE' : Boolean(glAccount.is_active);
  if (!active) {
    throw new BusinessRuleError(`GL account ${codeLabel} (${glAccount.name}) is not ACTIVE.`);
  }
  if (glAccount.account_type !== 'ASSET') {
    throw new BusinessRuleError(
      `Cash/Bank accounts must link to an ASSET GL account; ${codeLabel} is ${glAccount.account_type}.`
    );
  }
}

const ALLOWED_INSTRUMENT_TRANSITIONS = Object.freeze({
  ISSUED: ['PRESENTED', 'CLEARED', 'BOUNCED', 'CANCELLED', 'EXPIRED'],
  PRESENTED: ['CLEARED', 'BOUNCED', 'CANCELLED'],
  CLEARED: [],
  BOUNCED: [],
  CANCELLED: [],
  EXPIRED: []
});

function assertInstrumentTransitionAllowed(instrument, nextStatus) {
  const allowed = ALLOWED_INSTRUMENT_TRANSITIONS[instrument.status] || [];
  if (!allowed.includes(nextStatus)) {
    throw new BusinessRuleError(
      `Payment instrument ${instrument.instrument_code} cannot transition from ${instrument.status} to ${nextStatus}.`
    );
  }
}

function assertTxMakerCheckerSoD({ actorUserId, creatorUserId }) {
  if (creatorUserId && actorUserId && creatorUserId === actorUserId) {
    throw new ForbiddenError(
      'Segregation of Duties violation (SOD_BANKING_TX_MAKER_CHECKER): creator cannot post their own bank transaction.',
      ERROR_CODES.SOD_VIOLATION
    );
  }
}

function assertTransferMakerCheckerSoD({ actorUserId, creatorUserId }) {
  if (creatorUserId && actorUserId && creatorUserId === actorUserId) {
    throw new ForbiddenError(
      'Segregation of Duties violation (SOD_BANKING_TRANSFER_MAKER_CHECKER): creator cannot approve their own internal cash/bank transfer.',
      ERROR_CODES.SOD_VIOLATION
    );
  }
}

module.exports = {
  maskBankIdentifier,
  assertGlAccountValidForBanking,
  assertInstrumentTransitionAllowed,
  assertTxMakerCheckerSoD,
  assertTransferMakerCheckerSoD
};
