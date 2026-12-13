'use strict';

const { ConflictError, BusinessRuleError } = require('../../../utils/errors');

function normalizeEmail(email) {
  if (!email) return null;
  const clean = String(email).trim().toLowerCase();
  return clean || null;
}

function normalizePhone(phone) {
  if (!phone) return null;
  const digits = String(phone).replaceAll(/\D+/g, '');
  return digits.length >= 7 ? digits : null;
}

function normalizeName(name) {
  if (!name) return null;
  const clean = String(name).trim().toLowerCase().replaceAll(/\s+/g, ' ');
  return clean || null;
}

/**
 * Finds exact email/phone/company duplicates across Master Data customers and existing CRM leads.
 */
function findIdentityDuplicates({ candidate, existingCustomers = [], existingLeads = [] }) {
  const email = normalizeEmail(candidate.email);
  const phone = normalizePhone(candidate.phone);
  const companyName = normalizeName(candidate.companyName || candidate.fullName);

  const matchedCustomers = [];
  for (const c of existingCustomers) {
    const reasons = [];
    if (email && normalizeEmail(c.email) === email) reasons.push('EMAIL');
    if (phone && normalizePhone(c.phone) === phone) reasons.push('PHONE');
    if (companyName && normalizeName(c.name) === companyName) reasons.push('NAME');
    if (reasons.length > 0) {
      matchedCustomers.push({
        customerId: c.id,
        customerCode: c.customer_code,
        name: c.name,
        email: c.email || null,
        phone: c.phone || null,
        reasons
      });
    }
  }

  const matchedLeads = [];
  for (const l of existingLeads) {
    if (candidate.excludeLeadId && l.id === candidate.excludeLeadId) continue;
    const reasons = [];
    if (email && normalizeEmail(l.email) === email) reasons.push('EMAIL');
    if (phone && normalizePhone(l.phone) === phone) reasons.push('PHONE');
    if (reasons.length > 0) {
      matchedLeads.push({
        leadId: l.id,
        leadNumber: l.lead_number,
        fullName: l.full_name,
        status: l.status,
        reasons
      });
    }
  }

  return {
    hasDuplicate: matchedCustomers.length > 0 || matchedLeads.length > 0,
    matchedCustomers,
    matchedLeads
  };
}

function assertLeadCreationNoDuplicate({ duplicates, allowDuplicateWarningBypass = false }) {
  if (!duplicates.hasDuplicate || allowDuplicateWarningBypass) {
    return;
  }

  const strongLeadMatch = duplicates.matchedLeads.find(
    (m) => m.reasons.includes('EMAIL') || m.reasons.includes('PHONE')
  );
  if (strongLeadMatch) {
    throw new ConflictError(
      `Duplicate active CRM lead "${strongLeadMatch.leadNumber}" matches the same ${strongLeadMatch.reasons.join('/')}.`
    );
  }

  const strongCustomerMatch = duplicates.matchedCustomers.find(
    (m) => m.reasons.includes('EMAIL') || m.reasons.includes('PHONE')
  );
  if (strongCustomerMatch) {
    throw new ConflictError(
      `Customer "${strongCustomerMatch.name}" (${strongCustomerMatch.customerCode}) already exists with matching ${strongCustomerMatch.reasons.join('/')}. Link or pass allowDuplicateWarningBypass.`
    );
  }
}

/**
 * Prevents creating duplicate Master Data customer identities during Lead conversion.
 */
function resolveConversionCustomerStrategy({
  lead,
  matchedCustomers = [],
  existingCustomerId = null,
  createCustomerIfMissing = true
}) {
  if (lead.status === 'CONVERTED') {
    throw new BusinessRuleError(`Lead "${lead.lead_number}" is already converted.`);
  }
  if (lead.status === 'DISQUALIFIED') {
    throw new BusinessRuleError(`Disqualified lead "${lead.lead_number}" cannot be converted.`);
  }

  const targetExistingId = existingCustomerId || lead.linked_customer_id || null;
  if (targetExistingId) {
    return { mode: 'LINK_EXISTING', customerId: targetExistingId };
  }

  const strongMatch = matchedCustomers.find(
    (m) => m.reasons.includes('EMAIL') || m.reasons.includes('PHONE') || m.reasons.includes('NAME')
  );
  if (strongMatch) {
    return {
      mode: 'LINK_EXISTING',
      customerId: strongMatch.customerId,
      matchedCustomerCode: strongMatch.customerCode
    };
  }

  if (!createCustomerIfMissing) {
    throw new BusinessRuleError(
      'Conversion requires an existingCustomerId or createCustomerIfMissing=true.'
    );
  }

  return { mode: 'CREATE_SHARED_CUSTOMER', customerId: null };
}

module.exports = {
  normalizeEmail,
  normalizePhone,
  normalizeName,
  findIdentityDuplicates,
  assertLeadCreationNoDuplicate,
  resolveConversionCustomerStrategy
};
