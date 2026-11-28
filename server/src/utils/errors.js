'use strict';

const { HTTP_STATUS, ERROR_CODES } = require('@platform/shared');

const PG_UNIQUE_VIOLATION = '23505';
const PG_FOREIGN_KEY_VIOLATION = '23503';
const PG_CHECK_VIOLATION = '23514';
const PG_INVALID_TEXT_REPRESENTATION = '22P02';
const PG_SERIALIZATION_FAILURE = '40001';
const PG_DEADLOCK_DETECTED = '40P01';

/**
 * Base operational application error carrying stable machine-readable code and HTTP status.
 */
class AppError extends Error {
  /**
   * @param {{
   *   statusCode?: number,
   *   code?: string,
   *   message: string,
   *   details?: Array<object>,
   *   headers?: Record<string, string | number>,
   *   cause?: unknown
   * }} options
   */
  constructor(options) {
    super(options.message, options.cause ? { cause: options.cause } : undefined);
    this.name = this.constructor.name;
    this.statusCode = options.statusCode || HTTP_STATUS.INTERNAL_SERVER_ERROR;
    this.code = options.code || ERROR_CODES.INTERNAL_ERROR;
    this.details = Array.isArray(options.details) ? options.details : [];
    this.headers = options.headers || undefined;
    this.isOperational = true;
  }
}

class ValidationError extends AppError {
  constructor(message = 'The request contains invalid data.', details = []) {
    super({
      statusCode: HTTP_STATUS.BAD_REQUEST,
      code: ERROR_CODES.VALIDATION_ERROR,
      message,
      details
    });
  }
}

class AuthenticationError extends AppError {
  constructor(message = 'Authentication is required to access this resource.') {
    super({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.AUTHENTICATION_REQUIRED,
      message
    });
  }
}

class ForbiddenError extends AppError {
  constructor(message = 'You do not have permission to perform this action.') {
    super({
      statusCode: HTTP_STATUS.FORBIDDEN,
      code: ERROR_CODES.FORBIDDEN,
      message
    });
  }
}

class NotFoundError extends AppError {
  constructor(message = 'The requested resource was not found.') {
    super({
      statusCode: HTTP_STATUS.NOT_FOUND,
      code: ERROR_CODES.NOT_FOUND,
      message
    });
  }
}

class ConflictError extends AppError {
  constructor(
    message = 'The operation conflicts with the current resource state.',
    code = ERROR_CODES.CONFLICT,
    details = []
  ) {
    super({
      statusCode: HTTP_STATUS.CONFLICT,
      code,
      message,
      details
    });
  }
}

class BusinessRuleError extends AppError {
  constructor(message = 'Business rule validation failed.', details = []) {
    super({
      statusCode: HTTP_STATUS.UNPROCESSABLE_ENTITY,
      code: ERROR_CODES.BUSINESS_RULE_VIOLATION,
      message,
      details
    });
  }
}

class RateLimitError extends AppError {
  constructor(message = 'Rate limit exceeded. Please retry later.', retryAfterSeconds = 60) {
    super({
      statusCode: HTTP_STATUS.TOO_MANY_REQUESTS,
      code: ERROR_CODES.RATE_LIMIT_EXCEEDED,
      message,
      headers: {
        'Retry-After': String(Math.max(1, Math.ceil(Number(retryAfterSeconds) || 1)))
      }
    });
  }
}

class PayloadTooLargeError extends AppError {
  constructor(message = 'Request payload exceeds configured maximum size.') {
    super({
      statusCode: HTTP_STATUS.PAYLOAD_TOO_LARGE,
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
      message
    });
  }
}

class ServiceUnavailableError extends AppError {
  constructor(message = 'Service dependency is temporarily unavailable.', details = []) {
    super({
      statusCode: HTTP_STATUS.SERVICE_UNAVAILABLE,
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message,
      details
    });
  }
}

/**
 * Translates low-level PostgreSQL driver errors into sanitized operational AppErrors
 * without exposing raw SQL statements, table schemas, or database credentials.
 *
 * @param {unknown} err
 * @returns {AppError | null}
 */
function mapDatabaseError(err) {
  if (!err || typeof err !== 'object' || typeof err.code !== 'string') {
    return null;
  }

  switch (err.code) {
    case PG_UNIQUE_VIOLATION:
      return new ConflictError(
        'A resource with the same unique identifier already exists.',
        ERROR_CODES.DUPLICATE_RESOURCE
      );
    case PG_FOREIGN_KEY_VIOLATION:
      return new BusinessRuleError(
        'Referenced resource does not exist or cannot be removed while referenced.'
      );
    case PG_CHECK_VIOLATION:
      if (typeof err.message === 'string' && err.message.startsWith('IMMUTABLE_RECORD:')) {
        return new ConflictError(
          'Immutable records cannot be modified or deleted once recorded.',
          ERROR_CODES.CONFLICT
        );
      }
      return new BusinessRuleError('Database constraint or domain rule validation failed.');
    case PG_INVALID_TEXT_REPRESENTATION:
      return new ValidationError('Invalid identifier or data format in request.');
    case PG_SERIALIZATION_FAILURE:
    case PG_DEADLOCK_DETECTED:
      return new ConflictError(
        'Concurrent modification conflict; please retry the operation.',
        ERROR_CODES.CONFLICT
      );
    default:
      return null;
  }
}

module.exports = {
  AppError,
  ValidationError,
  AuthenticationError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  BusinessRuleError,
  RateLimitError,
  PayloadTooLargeError,
  ServiceUnavailableError,
  mapDatabaseError
};
