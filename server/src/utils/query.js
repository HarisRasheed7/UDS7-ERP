'use strict';

const { z } = require('zod');
const { PAGINATION_DEFAULTS } = require('@platform/shared');
const { ValidationError } = require('../utils/errors');

const DEFAULT_CURSOR_SCHEMA = z.record(z.string(), z.unknown());

/**
 * Converts validated pagination parameters into deterministic SQL offset/limit values
 * with a strict server-side ceiling.
 *
 * @param {{ page?: number, pageSize?: number }} [query]
 * @param {number} [maxPageSize]
 * @returns {{ page: number, pageSize: number, limit: number, offset: number }}
 */
function parsePaginationQuery(query = {}, maxPageSize = PAGINATION_DEFAULTS.MAX_PAGE_SIZE) {
  const rawPage = Number(query.page ?? PAGINATION_DEFAULTS.DEFAULT_PAGE);
  const rawPageSize = Number(query.pageSize ?? PAGINATION_DEFAULTS.DEFAULT_PAGE_SIZE);

  if (!Number.isInteger(rawPage) || rawPage < 1) {
    throw new ValidationError('Invalid pagination page parameter.', [
      { field: 'query.page', code: 'INVALID_VALUE', message: 'page must be an integer >= 1.' }
    ]);
  }
  if (!Number.isInteger(rawPageSize) || rawPageSize < 1 || rawPageSize > maxPageSize) {
    throw new ValidationError(`pageSize must be between 1 and ${maxPageSize}.`, [
      {
        field: 'query.pageSize',
        code: 'TOO_BIG',
        message: `pageSize must be an integer between 1 and ${maxPageSize}.`
      }
    ]);
  }

  return {
    page: rawPage,
    pageSize: rawPageSize,
    limit: rawPageSize,
    offset: (rawPage - 1) * rawPageSize
  };
}

/**
 * Parses comma-separated sort syntax (`-createdAt,name`) strictly against an
 * explicit field-to-column whitelist map, blocking arbitrary column injection.
 *
 * @param {string | undefined} sortParam
 * @param {Record<string, string>} allowedFieldsMap - e.g. { createdAt: 'created_at', name: 'name' }
 * @param {Array<{ field: string, column: string, direction: 'ASC' | 'DESC' }>} [defaultSort]
 * @returns {Array<{ field: string, column: string, direction: 'ASC' | 'DESC' }>}
 */
function parseSortQuery(sortParam, allowedFieldsMap, defaultSort = []) {
  if (!sortParam || typeof sortParam !== 'string' || sortParam.trim() === '') {
    return defaultSort;
  }

  const tokens = sortParam
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

  const parsed = [];
  for (const token of tokens) {
    const isDesc = token.startsWith('-');
    const field = isDesc ? token.slice(1) : token;
    const mappedColumn = Object.prototype.hasOwnProperty.call(allowedFieldsMap, field)
      ? allowedFieldsMap[field]
      : null;

    if (!mappedColumn) {
      throw new ValidationError(`Sort field "${field}" is not supported.`, [
        {
          field: 'query.sort',
          code: 'INVALID_SORT_FIELD',
          message: `Allowed sort fields: ${Object.keys(allowedFieldsMap).join(', ')}`
        }
      ]);
    }

    parsed.push({
      field,
      column: mappedColumn,
      direction: isDesc ? 'DESC' : 'ASC'
    });
  }

  return parsed;
}

/**
 * Encodes an opaque cursor token as base64url JSON for high-volume keyset pagination.
 * @param {object} payload
 * @returns {string}
 */
function encodeCursor(payload) {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Decodes and Zod-validates an opaque base64url cursor token, returning ValidationError on tamper/corruption.
 * @param {string} token
 * @param {import('zod').ZodTypeAny} [schema]
 * @returns {object}
 */
function decodeCursor(token, schema = DEFAULT_CURSOR_SCHEMA) {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new ValidationError('Cursor token cannot be empty.', [
      { field: 'query.cursor', code: 'INVALID_CURSOR', message: 'Invalid pagination cursor.' }
    ]);
  }

  let parsedJson;
  try {
    const raw = Buffer.from(token.trim(), 'base64url').toString('utf8');
    parsedJson = JSON.parse(raw);
  } catch {
    throw new ValidationError('Malformed pagination cursor.', [
      { field: 'query.cursor', code: 'INVALID_CURSOR', message: 'Cursor cannot be decoded.' }
    ]);
  }

  const result = schema.safeParse(parsedJson);
  if (!result.success) {
    throw new ValidationError('Invalid pagination cursor structure.', [
      { field: 'query.cursor', code: 'INVALID_CURSOR', message: 'Cursor failed validation.' }
    ]);
  }
  return result.data;
}

module.exports = {
  parsePaginationQuery,
  parseSortQuery,
  encodeCursor,
  decodeCursor
};
