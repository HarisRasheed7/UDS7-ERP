'use strict';

const { registerDocumentRoutes } = require('./api/documents.routes');
const documentsService = require('./application/documents.service');
const documentsDomain = require('./domain/validation');
const {
  LocalDiskDocumentStorageProvider,
  S3DocumentStorageProvider,
  createDocumentStorageProvider
} = require('./adapters/storageProvider');

module.exports = {
  registerDocumentRoutes,
  documentsService,
  documentsDomain,
  LocalDiskDocumentStorageProvider,
  S3DocumentStorageProvider,
  createDocumentStorageProvider
};
