'use strict';

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { TenantStorageAdapter } = require('../../../tenancy');
const { NotFoundError, ServiceUnavailableError } = require('../../../utils/errors');

/**
 * Generates an opaque, unguessable storage object filename for a version binary.
 * Raw object names contain only a version ordinal, CSPRNG UUID, and verified extension.
 *
 * @param {number} versionNumber
 * @param {string} safeExtension
 * @returns {string}
 */
function generateOpaqueObjectFilename(versionNumber, safeExtension) {
  const normalizedExt = safeExtension.startsWith('.') ? safeExtension : `.${safeExtension}`;
  return `v${Number(versionNumber)}_${crypto.randomUUID()}${normalizedExt}`;
}

/**
 * Private local filesystem storage provider backed by TenantStorageAdapter
 * (`orgs/{organizationId}/documents/{documentId}/...`). Never inside public web directories.
 */
class LocalDiskDocumentStorageProvider {
  constructor({ basePath }) {
    this.providerName = 'local';
    this.resolvedBasePath = path.resolve(basePath || './storage');
    this.adapter = new TenantStorageAdapter({ basePath: this.resolvedBasePath });
  }

  async putObject(tenantContext, { documentId, versionNumber, safeExtension, content }) {
    const objectFilename = generateOpaqueObjectFilename(versionNumber, safeExtension);
    const result = await this.adapter.putObject(tenantContext, {
      moduleSlug: 'documents',
      entityId: documentId,
      filename: objectFilename,
      content
    });
    return {
      provider: this.providerName,
      storageKey: result.key,
      bytes: result.bytes
    };
  }

  async getObject(tenantContext, storageKey) {
    return this.adapter.getObject(tenantContext, storageKey);
  }

  async deleteObject(tenantContext, storageKey) {
    if (!storageKey) return false;
    const absPath = this.adapter.resolveSafeAbsolutePath(storageKey, tenantContext);
    if (!fs.existsSync(absPath)) {
      return false;
    }
    await fs.promises.unlink(absPath);
    return true;
  }

  async verifyExists(tenantContext, storageKey) {
    const absPath = this.adapter.resolveSafeAbsolutePath(storageKey, tenantContext);
    if (!fs.existsSync(absPath)) {
      throw new NotFoundError('Stored binary file does not exist in isolated tenant storage.');
    }
    return true;
  }
}

/**
 * Remote S3-compatible object storage provider contract.
 * Wraps an injected SDK driver (`putObject`, `getObject`, `deleteObject`, `verifyExists`)
 * enforcing strict `orgs/{organizationId}/documents/...` key prefix isolation.
 */
class S3DocumentStorageProvider {
  constructor({ driver = null } = {}) {
    this.providerName = 's3';
    this.driver = driver;
  }

  #assertDriver() {
    if (!this.driver) {
      throw new ServiceUnavailableError(
        'S3 document storage provider selected without a configured object storage client driver.'
      );
    }
  }

  async putObject(tenantContext, { documentId, versionNumber, safeExtension, content }) {
    this.#assertDriver();
    const objectFilename = generateOpaqueObjectFilename(versionNumber, safeExtension);
    const storageKey = `orgs/${tenantContext.organizationId}/documents/${documentId}/${objectFilename}`;
    await this.driver.putObject({ key: storageKey, content });
    return {
      provider: this.providerName,
      storageKey,
      bytes: Buffer.byteLength(content)
    };
  }

  async getObject(tenantContext, storageKey) {
    this.#assertDriver();
    if (!storageKey.startsWith(`orgs/${tenantContext.organizationId}/`)) {
      throw new NotFoundError('Requested storage object was not found.');
    }
    return this.driver.getObject({ key: storageKey });
  }

  async deleteObject(tenantContext, storageKey) {
    this.#assertDriver();
    if (!storageKey.startsWith(`orgs/${tenantContext.organizationId}/`)) {
      return false;
    }
    return Boolean(await this.driver.deleteObject({ key: storageKey }));
  }
}

/**
 * Factory resolving the configured Document Storage Provider (`local` or `s3`).
 */
function createDocumentStorageProvider({ config = {}, s3Driver = null } = {}) {
  const provider = config.STORAGE_PROVIDER || 'local';
  if (provider === 's3') {
    return new S3DocumentStorageProvider({ driver: s3Driver });
  }
  return new LocalDiskDocumentStorageProvider({
    basePath: config.LOCAL_STORAGE_PATH || './storage'
  });
}

module.exports = {
  generateOpaqueObjectFilename,
  LocalDiskDocumentStorageProvider,
  S3DocumentStorageProvider,
  createDocumentStorageProvider
};
