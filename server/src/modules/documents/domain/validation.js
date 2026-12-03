'use strict';

const crypto = require('crypto');
const path = require('path');
const {
  ALLOWED_DOCUMENT_EXTENSION_MIMES,
  DEFAULT_MAX_DOCUMENT_BYTES,
  DOCUMENT_SCAN_STATUSES,
  ERROR_CODES,
  HTTP_STATUS
} = require('@platform/shared');
const {
  AppError,
  BusinessRuleError,
  PayloadTooLargeError,
  ValidationError
} = require('../../../utils/errors');

const BLOCKED_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.ps1',
  '.sh',
  '.bash',
  '.zsh',
  '.js',
  '.mjs',
  '.cjs',
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.php',
  '.py',
  '.rb',
  '.jar'
]);

const EICAR_SIGNATURE = Buffer.from(
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
  'ascii'
);

const SAFE_INLINE_PREVIEW_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain'
]);

function hasControlCharacters(value) {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/**
 * Sanitizes untrusted client filenames, blocking path traversal, directory separators,
 * control characters, and hidden/empty basenames.
 *
 * @param {string} rawFilename
 * @returns {{ sanitizedFilename: string, extension: string }}
 */
function sanitizeUploadFilename(rawFilename) {
  if (typeof rawFilename !== 'string') {
    throw new ValidationError('Filename must be a valid string.');
  }

  const trimmed = rawFilename.trim();
  if (!trimmed) {
    throw new ValidationError('Filename is required.');
  }
  if (hasControlCharacters(trimmed)) {
    throw new ValidationError('Filename contains disallowed control characters.');
  }
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    throw new ValidationError(
      'Filename must be a flat basename without directory separators or path traversal segments.'
    );
  }

  const sanitized = trimmed.replace(/[^A-Za-z0-9._ ()-]/g, '_').replace(/\s+/g, ' ');
  const ext = path.extname(sanitized).toLowerCase();

  if (!ext || sanitized === ext || sanitized.startsWith('.')) {
    throw new ValidationError('Filename must include a non-empty basename and file extension.');
  }
  if (BLOCKED_EXTENSIONS.has(ext) || !Object.hasOwn(ALLOWED_DOCUMENT_EXTENSION_MIMES, ext)) {
    throw new ValidationError(
      `File extension "${ext}" is not allowed by workspace document security policy.`
    );
  }

  return {
    sanitizedFilename: sanitized.slice(0, 240),
    extension: ext
  };
}

/**
 * Strips MIME parameters (`text/plain; charset=utf-8` -> `text/plain`).
 * @param {string} rawMime
 * @returns {string}
 */
function normalizeMimeType(rawMime) {
  if (typeof rawMime !== 'string') return '';
  return rawMime.split(';')[0].trim().toLowerCase();
}

/**
 * Inspects decoded binary magic bytes to reject spoofed extensions/MIME types or hidden executables/HTML.
 *
 * @param {Buffer} buffer
 * @param {string} extension
 */
function verifyMagicBytes(buffer, extension) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw new ValidationError('Uploaded file content cannot be empty.');
  }

  // Always block executable binary headers regardless of declared extension
  if (
    (buffer.length >= 2 && buffer[0] === 0x4d && buffer[1] === 0x5a) || // PE MZ
    (buffer.length >= 4 &&
      buffer[0] === 0x7f &&
      buffer[1] === 0x45 &&
      buffer[2] === 0x4c &&
      buffer[3] === 0x46) || // ELF
    (buffer.length >= 2 && buffer[0] === 0x23 && buffer[1] === 0x21) // #! shebang
  ) {
    throw new BusinessRuleError(
      'Executable binary header detected; executable payloads are rejected by file upload policy.'
    );
  }

  const headSample = buffer
    .subarray(0, Math.min(buffer.length, 256))
    .toString('utf8')
    .toLowerCase();
  if (
    headSample.includes('<script') ||
    headSample.includes('<!doctype html') ||
    headSample.includes('<html') ||
    headSample.includes('<svg')
  ) {
    throw new BusinessRuleError(
      'Active HTML/script/SVG markup detected inside uploaded payload; rejected by XSS containment policy.'
    );
  }

  switch (extension) {
    case '.pdf': {
      const sig = buffer.subarray(0, 5).toString('ascii');
      if (sig !== '%PDF-') {
        throw new BusinessRuleError(
          'Uploaded file bytes do not match PDF magic signature (%PDF-).'
        );
      }
      break;
    }
    case '.png': {
      const pngSig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      if (buffer.length < 8 || !buffer.subarray(0, 8).equals(pngSig)) {
        throw new BusinessRuleError('Uploaded file bytes do not match PNG magic signature.');
      }
      break;
    }
    case '.jpg':
    case '.jpeg': {
      if (buffer.length < 3 || buffer[0] !== 0xff || buffer[1] !== 0xd8 || buffer[2] !== 0xff) {
        throw new BusinessRuleError('Uploaded file bytes do not match JPEG magic signature.');
      }
      break;
    }
    case '.webp': {
      if (
        buffer.length < 12 ||
        buffer.subarray(0, 4).toString('ascii') !== 'RIFF' ||
        buffer.subarray(8, 12).toString('ascii') !== 'WEBP'
      ) {
        throw new BusinessRuleError('Uploaded file bytes do not match WebP magic signature.');
      }
      break;
    }
    case '.xlsx':
    case '.docx': {
      const zipSig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
      if (buffer.length < 4 || !buffer.subarray(0, 4).equals(zipSig)) {
        throw new BusinessRuleError(
          `Uploaded file bytes do not match compressed Office OpenXML (${extension}) magic signature.`
        );
      }
      break;
    }
    case '.json': {
      if (buffer.includes(0x00)) {
        throw new BusinessRuleError('Binary null bytes are invalid in JSON documents.');
      }
      try {
        JSON.parse(buffer.toString('utf8'));
      } catch {
        throw new BusinessRuleError('Uploaded .json payload failed UTF-8 JSON syntax validation.');
      }
      break;
    }
    case '.txt':
    case '.csv': {
      if (buffer.includes(0x00)) {
        throw new BusinessRuleError(`Binary null bytes are invalid in ${extension} text files.`);
      }
      break;
    }
    default:
      throw new ValidationError(`Unsupported document extension "${extension}".`);
  }
}

/**
 * Validates filename, MIME/extension allowlist, decoded byte size, base64 encoding, and magic bytes.
 */
function validateAndDecodeUpload({
  filename,
  mimeType,
  contentBase64,
  maxBytes = DEFAULT_MAX_DOCUMENT_BYTES
}) {
  const { sanitizedFilename, extension } = sanitizeUploadFilename(filename);
  const normalizedMime = normalizeMimeType(mimeType);
  const allowedMimes = ALLOWED_DOCUMENT_EXTENSION_MIMES[extension] || [];

  if (!allowedMimes.includes(normalizedMime)) {
    throw new ValidationError(
      `Declared MIME type "${normalizedMime || 'unknown'}" does not match allowed types for "${extension}".`
    );
  }

  if (typeof contentBase64 !== 'string' || !contentBase64.trim()) {
    throw new ValidationError('Uploaded base64 content cannot be empty.');
  }

  let encoded = contentBase64.trim();
  const dataUriMatch = encoded.match(/^data:[^;]+;base64,(.+)$/i);
  if (dataUriMatch) {
    encoded = dataUriMatch[1];
  }
  encoded = encoded.replace(/\s+/g, '');

  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
    throw new ValidationError('Uploaded file payload is not valid base64 data.');
  }

  const buffer = Buffer.from(encoded, 'base64');
  if (buffer.length === 0) {
    throw new ValidationError('Decoded file payload is empty.');
  }
  if (buffer.length > maxBytes) {
    throw new PayloadTooLargeError(
      `Uploaded file (${buffer.length} bytes) exceeds maximum allowed limit of ${maxBytes} bytes.`
    );
  }

  verifyMagicBytes(buffer, extension);

  const checksumSha256 = crypto.createHash('sha256').update(buffer).digest('hex');

  return {
    sanitizedFilename,
    safeExtension: extension,
    normalizedMimeType: allowedMimes[0],
    buffer,
    byteSize: buffer.length,
    checksumSha256
  };
}

/**
 * Executes pluggable malware scan hook (with deterministic EICAR signature detection fallback).
 *
 * @param {Buffer} buffer
 * @param {object} metadata
 * @param {{ malwareScanner?: Function }} [options]
 * @returns {Promise<{ scanStatus: string, scanDetails: object }>}
 */
async function runMalwareScanHook(buffer, metadata, options = {}) {
  const scannedAt = new Date().toISOString();

  if (typeof options.malwareScanner === 'function') {
    const customResult = await options.malwareScanner(buffer, metadata);
    const status =
      customResult?.scanStatus === DOCUMENT_SCAN_STATUSES.QUARANTINED
        ? DOCUMENT_SCAN_STATUSES.QUARANTINED
        : customResult?.scanStatus === DOCUMENT_SCAN_STATUSES.PENDING
          ? DOCUMENT_SCAN_STATUSES.PENDING
          : DOCUMENT_SCAN_STATUSES.CLEAN;

    return {
      scanStatus: status,
      scanDetails: {
        engine: customResult?.engine || 'custom-scanner',
        scannedAt,
        reason: customResult?.reason || null
      }
    };
  }

  if (buffer.includes(EICAR_SIGNATURE)) {
    return {
      scanStatus: DOCUMENT_SCAN_STATUSES.QUARANTINED,
      scanDetails: {
        engine: 'built-in-signature-guard',
        scannedAt,
        signatureMatched: 'EICAR-STANDARD-ANTIVIRUS-TEST-FILE',
        reason: 'Standard EICAR malware test signature quarantined automatically.'
      }
    };
  }

  return {
    scanStatus: DOCUMENT_SCAN_STATUSES.CLEAN,
    scanDetails: {
      engine: 'built-in-signature-guard',
      scannedAt,
      reason: 'No disallowed signatures matched.'
    }
  };
}

/**
 * Computes optional retention expiration timestamp from `retentionDays`.
 * @param {number | null | undefined} retentionDays
 * @returns {Date | null}
 */
function computeRetentionUntil(retentionDays) {
  if (retentionDays === null || retentionDays === undefined) {
    return null;
  }
  const days = Number(retentionDays);
  if (!Number.isInteger(days) || days < 1) {
    return null;
  }
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

/**
 * Signs a short-lived HMAC-SHA256 download grant bound cleanly to org, doc, version, and user.
 */
function signDownloadToken({
  secret,
  organizationId,
  documentId,
  versionNumber,
  userId,
  ttlSeconds = 60
}) {
  const boundedTtl = Math.min(Math.max(Number(ttlSeconds) || 60, 10), 300);
  const exp = Math.floor(Date.now() / 1000) + boundedTtl;
  const payload = {
    org: organizationId,
    doc: documentId,
    ver: Number(versionNumber),
    usr: userId,
    exp
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signature = crypto
    .createHmac('sha256', String(secret))
    .update(encodedPayload)
    .digest('base64url');

  return {
    token: `${encodedPayload}.${signature}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    ttlSeconds: boundedTtl
  };
}

/**
 * Verifies a short-lived HMAC-SHA256 download token with constant-time signature comparison.
 */
function verifyDownloadToken({ secret, token }) {
  if (typeof token !== 'string' || !token.includes('.')) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.INVALID_TOKEN,
      message: 'Malformed signed download token.'
    });
  }

  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.INVALID_TOKEN,
      message: 'Invalid signed download token structure.'
    });
  }

  const [encodedPayload, suppliedSig] = parts;
  const expectedSig = crypto
    .createHmac('sha256', String(secret))
    .update(encodedPayload)
    .digest('base64url');

  const suppliedBuf = Buffer.from(suppliedSig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (
    suppliedBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(suppliedBuf, expectedBuf)
  ) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.INVALID_TOKEN,
      message: 'Signed download token signature is invalid.'
    });
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.INVALID_TOKEN,
      message: 'Signed download token payload could not be decoded.'
    });
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (!parsed || typeof parsed.exp !== 'number' || parsed.exp < nowSec) {
    throw new AppError({
      statusCode: HTTP_STATUS.UNAUTHORIZED,
      code: ERROR_CODES.TOKEN_EXPIRED,
      message: 'Signed download token has expired. Request a new download link.'
    });
  }

  return parsed;
}

/**
 * Builds hardened response headers blocking MIME sniffing, public caching, and script execution.
 */
function buildSafeDownloadHeaders({
  filename,
  mimeType,
  byteSize,
  checksumSha256,
  disposition = 'attachment'
}) {
  const safeName = String(filename || 'document')
    .replace(/\.\./g, '_')
    .replace(/["\r\n\\/]/g, '_')
    .slice(0, 180);
  const canInline = disposition === 'inline' && SAFE_INLINE_PREVIEW_MIMES.has(mimeType);
  const dispositionType = canInline ? 'inline' : 'attachment';

  return {
    'Content-Type': mimeType || 'application/octet-stream',
    'Content-Disposition': `${dispositionType}; filename="${safeName}"`,
    'Content-Length': String(byteSize),
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; sandbox",
    'Cache-Control': 'private, no-store, no-cache, must-revalidate',
    Pragma: 'no-cache',
    ETag: `"sha256-${checksumSha256}"`
  };
}

/**
 * Public API serializers strictly omitting internal `storage_key` / filesystem paths.
 */
function serializeFolder(row) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    parentFolderId: row.parent_folder_id || null,
    name: row.name,
    description: row.description || null,
    status: row.status,
    version: Number(row.version),
    documentCount: row.document_count !== undefined ? Number(row.document_count) : undefined,
    createdBy: row.created_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serializeDocumentVersion(row) {
  if (!row) return null;
  return {
    id: row.id,
    documentId: row.document_id,
    versionNumber: Number(row.version_number),
    originalFilename: row.original_filename,
    safeExtension: row.safe_extension,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size),
    checksumSha256: row.checksum_sha256,
    scanStatus: row.scan_status,
    scanDetails: row.scan_details || {},
    changeNote: row.change_note || null,
    uploadedBy: row.uploaded_by || null,
    createdAt: row.created_at
  };
}

function serializeDocumentLink(row) {
  if (!row) return null;
  return {
    id: row.id,
    documentId: row.document_id,
    entityType: row.entity_type,
    entityId: row.entity_id,
    linkRole: row.link_role,
    linkedBy: row.linked_by || null,
    createdAt: row.created_at
  };
}

function serializeDocument(row, extras = {}) {
  if (!row) return null;
  return {
    id: row.id,
    organizationId: row.organization_id,
    companyId: row.company_id || null,
    branchId: row.branch_id || null,
    folderId: row.folder_id || null,
    folderName: row.folder_name || null,
    title: row.title,
    originalFilename: row.original_filename,
    safeExtension: row.safe_extension,
    mimeType: row.mime_type,
    byteSize: Number(row.byte_size),
    checksumSha256: row.checksum_sha256,
    category: row.category,
    description: row.description || null,
    tags: Array.isArray(row.tags) ? row.tags : [],
    visibilityScope: row.visibility_scope,
    scanStatus: row.scan_status,
    scanDetails: row.scan_details || {},
    currentVersion: Number(row.current_version),
    retentionDays: row.retention_days !== null ? Number(row.retention_days) : null,
    retentionUntil: row.retention_until || null,
    status: row.status,
    archivedAt: row.archived_at || null,
    version: Number(row.version),
    uploadedBy: row.uploaded_by || null,
    updatedBy: row.updated_by || null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(extras.versions ? { versions: extras.versions.map(serializeDocumentVersion) } : {}),
    ...(extras.links ? { links: extras.links.map(serializeDocumentLink) } : {})
  };
}

module.exports = {
  BLOCKED_EXTENSIONS,
  SAFE_INLINE_PREVIEW_MIMES,
  sanitizeUploadFilename,
  normalizeMimeType,
  verifyMagicBytes,
  validateAndDecodeUpload,
  runMalwareScanHook,
  computeRetentionUntil,
  signDownloadToken,
  verifyDownloadToken,
  buildSafeDownloadHeaders,
  serializeFolder,
  serializeDocumentVersion,
  serializeDocumentLink,
  serializeDocument
};
