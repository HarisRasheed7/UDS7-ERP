'use strict';

const { ValidationError } = require('../utils/errors');

/**
 * Maps a Zod issue array into the canonical API field validation details shape.
 * @param {import('zod').ZodError} zodError
 * @param {string} [sourcePrefix]
 * @returns {Array<{ field: string, code: string, message: string }>}
 */
function formatZodIssues(zodError, sourcePrefix = '') {
  const issues = Array.isArray(zodError && zodError.issues) ? zodError.issues : [];
  return issues.map((issue) => {
    const rawPath = Array.isArray(issue.path) ? issue.path.join('.') : '';
    const field =
      sourcePrefix && rawPath ? `${sourcePrefix}.${rawPath}` : rawPath || sourcePrefix || 'request';

    return {
      field,
      code: String(issue.code || 'INVALID_VALUE').toUpperCase(),
      message: issue.message
    };
  });
}

/**
 * Fastify preHandler factory enforcing strict Zod validation across params, query,
 * headers, and body before controllers/services execute.
 *
 * Parsed Zod output replaces request.body / request.query / request.params (and is
 * mirrored in request.validated) to strip unrecognized fields against mass assignment.
 *
 * @param {{
 *   body?: import('zod').ZodTypeAny,
 *   query?: import('zod').ZodTypeAny,
 *   params?: import('zod').ZodTypeAny,
 *   headers?: import('zod').ZodTypeAny
 * }} schemas
 */
function validateRequest(schemas = {}) {
  const parts = ['params', 'query', 'headers', 'body'].filter((key) => Boolean(schemas[key]));

  return async function validationPreHandler(request) {
    const details = [];
    const validated = {};

    for (const part of parts) {
      const schema = schemas[part];
      const result = await schema.safeParseAsync(request[part]);
      if (!result.success) {
        const prefix = part === 'body' ? '' : part;
        details.push(...formatZodIssues(result.error, prefix));
      } else {
        validated[part] = result.data;
      }
    }

    if (details.length > 0) {
      throw new ValidationError('The request contains invalid data.', details);
    }

    request.validated = validated;
    if (validated.params !== undefined) request.params = validated.params;
    if (validated.query !== undefined) request.query = validated.query;
    if (validated.body !== undefined) request.body = validated.body;
  };
}

module.exports = {
  formatZodIssues,
  validateRequest
};
