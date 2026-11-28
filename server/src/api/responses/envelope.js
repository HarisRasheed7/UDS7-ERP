'use strict';

const { HTTP_STATUS, buildSuccessEnvelope, buildErrorEnvelope } = require('@platform/shared');

/**
 * Computes consistent collection pagination metadata (offset or cursor mode).
 * @param {{
 *   page?: number,
 *   pageSize: number,
 *   total?: number,
 *   nextCursor?: string | null,
 *   hasNext?: boolean
 * }} options
 */
function buildCollectionMeta(options) {
  const { page, pageSize, total, nextCursor, hasNext } = options;

  if (nextCursor !== undefined) {
    return {
      pageSize,
      nextCursor: nextCursor || null,
      hasNext: Boolean(hasNext)
    };
  }

  const safeTotal = typeof total === 'number' && total >= 0 ? total : 0;
  const currentPage = page && page >= 1 ? page : 1;
  const totalPages = safeTotal === 0 ? 0 : Math.ceil(safeTotal / pageSize);

  return {
    page: currentPage,
    pageSize,
    total: safeTotal,
    totalPages,
    hasNext: typeof hasNext === 'boolean' ? hasNext : currentPage < totalPages
  };
}

/**
 * Sends a canonical single-resource / command JSON success response.
 */
function sendSuccess(reply, request, data, statusCode = HTTP_STATUS.OK) {
  return reply.code(statusCode).send(buildSuccessEnvelope(data, request && request.id));
}

function sendCreated(reply, request, data) {
  return sendSuccess(reply, request, data, HTTP_STATUS.CREATED);
}

function sendAccepted(reply, request, data) {
  return sendSuccess(reply, request, data, HTTP_STATUS.ACCEPTED);
}

function sendNoContent(reply) {
  return reply.code(HTTP_STATUS.NO_CONTENT).send();
}

/**
 * Sends a canonical paginated JSON collection response with server-controlled metadata.
 */
function sendPaginated(reply, request, collectionResult) {
  const { items = [], ...metaInput } = collectionResult || {};
  const meta = buildCollectionMeta(metaInput);
  return reply.code(HTTP_STATUS.OK).send(buildSuccessEnvelope(items, request && request.id, meta));
}

/**
 * Sends a canonical sanitized JSON error response.
 */
function sendError(reply, request, { statusCode, code, message, details = [], headers }) {
  if (headers && typeof headers === 'object') {
    for (const [headerName, headerValue] of Object.entries(headers)) {
      reply.header(headerName, String(headerValue));
    }
  }

  return reply
    .code(statusCode || HTTP_STATUS.INTERNAL_SERVER_ERROR)
    .send(buildErrorEnvelope({ code, message, details }, request && request.id));
}

module.exports = {
  buildCollectionMeta,
  sendSuccess,
  sendCreated,
  sendAccepted,
  sendNoContent,
  sendPaginated,
  sendError
};
