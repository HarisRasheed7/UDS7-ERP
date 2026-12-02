'use strict';

const { ZodError } = require('zod');
const { HTTP_STATUS, ERROR_CODES } = require('@platform/shared');
const {
  AppError,
  ValidationError,
  PayloadTooLargeError,
  mapDatabaseError
} = require('../utils/errors');
const { sendError } = require('../api/responses/envelope');
const { formatZodIssues } = require('./validation');
const { categorizeError, redactSensitiveValue, sanitizeRequestPath } = require('../observability');

/**
 * Converts unknown thrown errors into normalized, sanitized HTTP responses
 * without exposing stack traces, SQL, file paths, or secrets on 5xx failures.
 *
 * @param {unknown} error
 * @returns {AppError}
 */
function normalizeError(error) {
  if (error instanceof AppError) {
    return error;
  }

  if (
    error instanceof ZodError ||
    (error && error.name === 'ZodError' && Array.isArray(error.issues))
  ) {
    return new ValidationError('The request contains invalid data.', formatZodIssues(error));
  }

  if (error && (error.code === 'FST_ERR_CTP_BODY_TOO_LARGE' || error.statusCode === 413)) {
    return new PayloadTooLargeError();
  }

  if (
    error &&
    (error.code === 'FST_ERR_CTP_INVALID_JSON_BODY' ||
      error.code === 'FST_ERR_CTP_EMPTY_JSON_BODY' ||
      (error instanceof SyntaxError && error.statusCode === 400))
  ) {
    return new ValidationError('Malformed JSON request body.', [
      { field: 'body', code: 'INVALID_JSON', message: 'Request body must be valid JSON.' }
    ]);
  }

  const mappedDbError = mapDatabaseError(error);
  if (mappedDbError) {
    return mappedDbError;
  }

  // Handle Fastify built-in validation/http errors with explicit 4xx status cleanly
  if (
    error &&
    typeof error.statusCode === 'number' &&
    error.statusCode >= 400 &&
    error.statusCode < 500
  ) {
    const codeByStatus = {
      [HTTP_STATUS.BAD_REQUEST]: ERROR_CODES.VALIDATION_ERROR,
      [HTTP_STATUS.UNAUTHORIZED]: ERROR_CODES.AUTHENTICATION_REQUIRED,
      [HTTP_STATUS.FORBIDDEN]: ERROR_CODES.FORBIDDEN,
      [HTTP_STATUS.NOT_FOUND]: ERROR_CODES.NOT_FOUND,
      [HTTP_STATUS.CONFLICT]: ERROR_CODES.CONFLICT,
      [HTTP_STATUS.UNPROCESSABLE_ENTITY]: ERROR_CODES.BUSINESS_RULE_VIOLATION,
      [HTTP_STATUS.TOO_MANY_REQUESTS]: ERROR_CODES.RATE_LIMIT_EXCEEDED
    };

    return new AppError({
      statusCode: error.statusCode,
      code:
        (typeof error.code === 'string' && ERROR_CODES[error.code]) ||
        codeByStatus[error.statusCode] ||
        ERROR_CODES.VALIDATION_ERROR,
      message: error.message || 'Invalid request.'
    });
  }

  return new AppError({
    statusCode: HTTP_STATUS.INTERNAL_SERVER_ERROR,
    code: ERROR_CODES.INTERNAL_ERROR,
    message: 'An internal server error occurred.',
    details: [],
    cause: error
  });
}

/**
 * Registers global 404 Not Found and centralized exception handlers on Fastify.
 * @param {import('fastify').FastifyInstance} app
 */
function registerErrorHandling(app) {
  app.setNotFoundHandler((request, reply) => {
    return sendError(reply, request, {
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.NOT_FOUND,
      message: 'The requested API resource was not found.',
      details: []
    });
  });

  app.setErrorHandler((error, request, reply) => {
    const normalized = normalizeError(error);
    const isServerError = normalized.statusCode >= 500;
    const category = categorizeError(normalized);
    const sanitizedPath = sanitizeRequestPath(
      (request.routeOptions && request.routeOptions.url) || request.url
    );

    if (request.telemetryTracker) {
      request.telemetryTracker.recordErrorEvent({
        category,
        code: normalized.code,
        statusCode: normalized.statusCode,
        route: sanitizedPath,
        method: request.method,
        correlationId: request.correlationId,
        requestId: request.id
      });
    }

    if (isServerError) {
      request.log.error(
        {
          err: redactSensitiveValue(error),
          category,
          code: normalized.code,
          correlationId: request.correlationId,
          requestId: request.id,
          route: sanitizedPath
        },
        'Unhandled server request error'
      );
    } else {
      request.log.warn(
        {
          category,
          code: normalized.code,
          statusCode: normalized.statusCode,
          correlationId: request.correlationId,
          requestId: request.id,
          route: sanitizedPath
        },
        'Handled client request error'
      );
    }

    return sendError(reply, request, {
      statusCode: normalized.statusCode,
      code: normalized.code,
      message: isServerError ? 'An internal server error occurred.' : normalized.message,
      details: isServerError ? [] : normalized.details,
      headers: normalized.headers
    });
  });
}

module.exports = {
  normalizeError,
  registerErrorHandling
};
