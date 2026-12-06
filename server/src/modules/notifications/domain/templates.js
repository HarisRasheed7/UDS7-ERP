'use strict';

const { BusinessRuleError } = require('../../../utils/errors');

const FORBIDDEN_TOKEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const UNSAFE_ACTION_URL_RE = /(?:javascript:|data:|vbscript:|[?&]token=|[?&]approve=)/i;

function escapeHtml(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function resolveTemplateVar(variables, pathStr) {
  if (!pathStr || typeof pathStr !== 'string') return '';
  const parts = pathStr.trim().split('.');
  let current = variables;
  for (const seg of parts) {
    if (FORBIDDEN_TOKEN_SEGMENTS.has(seg)) {
      throw new BusinessRuleError(`Unsafe template variable segment "${seg}" is rejected.`);
    }
    if (current === null || current === undefined || typeof current !== 'object') {
      return '';
    }
    if (!Object.prototype.hasOwnProperty.call(current, seg)) {
      return '';
    }
    current = current[seg];
  }
  return current === null || current === undefined ? '' : String(current);
}

/**
 * Renders `{{path.to.var}}` placeholders safely without eval/Function.
 * HTML-escapes interpolated values when `escapeValues` is enabled (default true for bodies/subjects).
 */
function renderTemplateString(template, variables = {}, { escapeValues = true } = {}) {
  if (!template || typeof template !== 'string') return '';
  return template.replace(/\{\{\s*([a-zA-Z0-9_.]+)\s*\}\}/g, (_m, varPath) => {
    const raw = resolveTemplateVar(variables, varPath);
    return escapeValues ? escapeHtml(raw) : raw;
  });
}

/**
 * Ensures notification links point only to relative protected UI routes and never
 * embed unsafe scripts or privilege-granting one-click tokens.
 */
function sanitizeNotificationActionUrl(url) {
  if (!url) return null;
  const trimmed = String(url).trim();
  if (!trimmed) return null;
  if (UNSAFE_ACTION_URL_RE.test(trimmed)) {
    throw new BusinessRuleError(
      'Unsafe notification action URL rejected (privileged tokens or executable URI schemes are forbidden).'
    );
  }
  if (!trimmed.startsWith('/')) {
    throw new BusinessRuleError(
      'Notification actionUrl must be a relative in-app route (e.g. /workflows).'
    );
  }
  return trimmed.slice(0, 300);
}

/**
 * Masks sensitive payload values before writing to external channels (EMAIL / PUSH / SMS).
 */
function buildSafeExternalSummary({
  title,
  summary,
  sensitivityLevel = 'NORMAL',
  actionUrl = null
}) {
  const level = String(sensitivityLevel || 'NORMAL').toUpperCase();
  const routeHint = actionUrl ? ` Open ${actionUrl} inside the ERP platform to review.` : '';
  if (level === 'HIGH') {
    return `A high-sensitivity ERP event requires your review in the Notification Center.${routeHint}`;
  }
  if (level === 'SENSITIVE') {
    return `${title}.${routeHint}`;
  }
  return `${summary}${routeHint}`;
}

/**
 * Evaluates HH:MM quiet hours window including overnight wrap (e.g., 22:00 -> 07:00).
 */
function isWithinQuietHours({ quietHoursStart, quietHoursEnd }, nowDate = new Date()) {
  if (!quietHoursStart || !quietHoursEnd) return false;
  const parseMinutes = (hhmm) => {
    const match = String(hhmm).match(/^([01]\d|2[0-3]):([0-5]\d)$/);
    if (!match) return null;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const startMin = parseMinutes(quietHoursStart);
  const endMin = parseMinutes(quietHoursEnd);
  if (startMin === null || endMin === null || startMin === endMin) return false;

  const currentMin = nowDate.getUTCHours() * 60 + nowDate.getUTCMinutes();
  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  return currentMin >= startMin || currentMin < endMin;
}

module.exports = {
  escapeHtml,
  renderTemplateString,
  sanitizeNotificationActionUrl,
  buildSafeExternalSummary,
  isWithinQuietHours
};
