'use strict';

const {
  REDACTED_MARKER,
  isSensitiveKey,
  redactSensitiveString,
  redactSensitiveValue
} = require('./redaction');
const {
  ERROR_CATEGORIES,
  categorizeError,
  sanitizeRequestPath,
  OperationalTelemetryTracker,
  registerResponseTelemetry
} = require('./telemetry');

module.exports = {
  REDACTED_MARKER,
  isSensitiveKey,
  redactSensitiveString,
  redactSensitiveValue,
  ERROR_CATEGORIES,
  categorizeError,
  sanitizeRequestPath,
  OperationalTelemetryTracker,
  registerResponseTelemetry
};
