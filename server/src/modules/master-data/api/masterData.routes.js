'use strict';

const {
  API_HEADERS,
  MASTER_DATA_STATUSES,
  PERMISSIONS,
  createAddressSchema,
  createBrandSchema,
  createCategorySchema,
  createContactSchema,
  createCurrencySchema,
  createCustomerSchema,
  createPaymentTermSchema,
  createProductBarcodeInputSchema,
  createProductSchema,
  createProductVariantInputSchema,
  createSupplierSchema,
  createTaxProfileSchema,
  createUomConversionSchema,
  createUomSchema,
  duplicateCheckSchema,
  masterDataImportSchema,
  masterDataListQuerySchema,
  updateCategorySchema,
  updateCurrencySchema,
  updateCustomerSchema,
  updatePaymentTermSchema,
  updateProductSchema,
  updateSupplierSchema,
  updateTaxProfileSchema,
  uuidParamSchema
} = require('@platform/shared');
const { evaluateAuthorization } = require('../../../authorization');
const { sendCreated, sendSuccess } = require('../../../api/responses/envelope');
const {
  authenticateRequest,
  createAuthorizationGuard,
  resolveTenantContext,
  validateRequest
} = require('../../../middleware');
const { ForbiddenError, ServiceUnavailableError } = require('../../../utils/errors');
const masterDataService = require('../application/masterData.service');

function requestMeta(request) {
  return {
    ip: request.ip || null,
    requestId: request.id,
    correlationId: request.correlationId
  };
}

function ensurePool(pool, request) {
  const activePool = pool ?? request?.serverDbPool;
  if (!activePool) {
    throw new ServiceUnavailableError('Database pool is not configured for master data.');
  }
  return activePool;
}

function createAnyPermissionGuard({ pool, tenantCache = null }) {
  return function requireAnyPermission(permissionCodes) {
    return async function anyPermissionPreHandler(request) {
      const activePool = ensurePool(pool, request);
      if (!request.user || !request.tenantContext) {
        throw new ForbiddenError('Verified authentication and organization context are required.');
      }

      const scope = {
        companyId: request.tenantContext.companyId || undefined,
        branchId: request.tenantContext.branchId || undefined
      };

      for (const code of permissionCodes) {
        const decision = await evaluateAuthorization({
          pool: activePool,
          tenantContext: request.tenantContext,
          permissionCode: code,
          scope,
          tenantCache: tenantCache ?? request.tenantCache ?? null
        });
        if (decision?.allowed) {
          request.authorizationDecision = decision;
          return;
        }
      }

      throw new ForbiddenError('Missing required authorization permission.', permissionCodes);
    };
  };
}

async function registerMasterDataRoutes(fastify, options = {}) {
  const { config, pool = null, tenantCache = null } = options;
  const requireAuth = authenticateRequest({ pool, config });
  const requireTenant = resolveTenantContext({ pool, tenantCache });
  const requirePermission = createAuthorizationGuard({ pool, tenantCache });
  const requireAnyPermission = createAnyPermissionGuard({ pool, tenantCache });

  // -------------------------------------------------------------------------
  // Reference Data: Currencies, Tax Profiles, Payment Terms, UOMs, Brands, Categories
  // -------------------------------------------------------------------------

  fastify.get(
    '/master-data/currencies',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listCurrencies({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/currencies',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ body: createCurrencySchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createCurrency({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { currency: result.currency });
    }
  );

  fastify.patch(
    '/master-data/currencies/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ params: uuidParamSchema, body: updateCurrencySchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.updateCurrency({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        id: request.params.id,
        input: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { currency: result.currency });
    }
  );

  fastify.get(
    '/master-data/tax-profiles',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listTaxProfiles({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/tax-profiles',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ body: createTaxProfileSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createTaxProfile({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { taxProfile: result.taxProfile });
    }
  );

  fastify.patch(
    '/master-data/tax-profiles/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ params: uuidParamSchema, body: updateTaxProfileSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.updateTaxProfile({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        id: request.params.id,
        input: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { taxProfile: result.taxProfile });
    }
  );

  fastify.get(
    '/master-data/payment-terms',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listPaymentTerms({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/payment-terms',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ body: createPaymentTermSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createPaymentTerm({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { paymentTerm: result.paymentTerm });
    }
  );

  fastify.patch(
    '/master-data/payment-terms/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ params: uuidParamSchema, body: updatePaymentTermSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.updatePaymentTerm({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        id: request.params.id,
        input: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { paymentTerm: result.paymentTerm });
    }
  );

  fastify.get(
    '/master-data/uoms',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listUoms({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/uoms',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ body: createUomSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createUom({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { uom: result.uom });
    }
  );

  fastify.post(
    '/master-data/uoms/conversions',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ body: createUomConversionSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createUomConversion({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.get(
    '/master-data/brands',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listBrands({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/brands',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ body: createBrandSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createBrand({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { brand: result.brand });
    }
  );

  fastify.get(
    '/master-data/categories',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listCategories({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/categories',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ body: createCategorySchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createCategory({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { category: result.category });
    }
  );

  fastify.patch(
    '/master-data/categories/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE),
        validateRequest({ params: uuidParamSchema, body: updateCategorySchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.updateCategory({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        id: request.params.id,
        input: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { category: result.category });
    }
  );

  // -------------------------------------------------------------------------
  // Reusable Contacts & Addresses
  // -------------------------------------------------------------------------

  fastify.get(
    '/master-data/contacts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requireAnyPermission([
          PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
          PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
          PERMISSIONS.SUPPLIERS_PROFILE_VIEW
        ]),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listContacts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/contacts',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requireAnyPermission([
          PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE,
          PERMISSIONS.CUSTOMERS_PROFILE_CREATE,
          PERMISSIONS.CUSTOMERS_PROFILE_EDIT,
          PERMISSIONS.SUPPLIERS_PROFILE_CREATE,
          PERMISSIONS.SUPPLIERS_PROFILE_EDIT
        ]),
        validateRequest({ body: createContactSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createContact({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { contact: result.contact });
    }
  );

  fastify.get(
    '/master-data/addresses',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requireAnyPermission([
          PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
          PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
          PERMISSIONS.SUPPLIERS_PROFILE_VIEW
        ]),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listAddresses({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/addresses',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requireAnyPermission([
          PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE,
          PERMISSIONS.CUSTOMERS_PROFILE_CREATE,
          PERMISSIONS.CUSTOMERS_PROFILE_EDIT,
          PERMISSIONS.SUPPLIERS_PROFILE_CREATE,
          PERMISSIONS.SUPPLIERS_PROFILE_EDIT
        ]),
        validateRequest({ body: createAddressSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createAddress({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { address: result.address });
    }
  );

  // -------------------------------------------------------------------------
  // Product & Service Catalog, Variants, Barcodes
  // -------------------------------------------------------------------------

  fastify.get(
    '/master-data/products',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.PRODUCTS_CATALOG_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listProducts({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/products',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.PRODUCTS_CATALOG_CREATE),
        validateRequest({ body: createProductSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createProduct({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { product: result.product });
    }
  );

  fastify.get(
    '/master-data/products/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.PRODUCTS_CATALOG_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.getProduct({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { product: result.product });
    }
  );

  fastify.patch(
    '/master-data/products/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requireAnyPermission([
          PERMISSIONS.PRODUCTS_CATALOG_EDIT,
          PERMISSIONS.PRODUCTS_PRICE_MANAGE,
          PERMISSIONS.PRODUCTS_COST_EDIT
        ]),
        validateRequest({ params: uuidParamSchema, body: updateProductSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.updateProduct({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        input: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { product: result.product });
    }
  );

  fastify.post(
    '/master-data/products/:id/archive',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.PRODUCTS_CATALOG_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.setProductArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        targetStatus: MASTER_DATA_STATUSES.ARCHIVED,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { product: result.product });
    }
  );

  fastify.post(
    '/master-data/products/:id/restore',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.PRODUCTS_CATALOG_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.setProductArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        targetStatus: MASTER_DATA_STATUSES.ACTIVE,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { product: result.product });
    }
  );

  fastify.post(
    '/master-data/products/:id/variants',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.PRODUCTS_CATALOG_EDIT),
        validateRequest({ params: uuidParamSchema, body: createProductVariantInputSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.addProductVariant({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        productId: request.params.id,
        input: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  fastify.post(
    '/master-data/products/:id/barcodes',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.PRODUCTS_CATALOG_EDIT),
        validateRequest({ params: uuidParamSchema, body: createProductBarcodeInputSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.addProductBarcode({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        productId: request.params.id,
        input: request.body,
        context: requestMeta(request)
      });
      return sendCreated(reply, request, result);
    }
  );

  // -------------------------------------------------------------------------
  // Customers & Suppliers
  // -------------------------------------------------------------------------

  fastify.get(
    '/master-data/customers',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMERS_PROFILE_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listCustomers({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/customers',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMERS_PROFILE_CREATE),
        validateRequest({ body: createCustomerSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createCustomer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { customer: result.customer });
    }
  );

  fastify.get(
    '/master-data/customers/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMERS_PROFILE_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.getCustomer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { customer: result.customer });
    }
  );

  fastify.patch(
    '/master-data/customers/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMERS_PROFILE_EDIT),
        validateRequest({ params: uuidParamSchema, body: updateCustomerSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.updateCustomer({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        input: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { customer: result.customer });
    }
  );

  fastify.post(
    '/master-data/customers/:id/archive',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMERS_PROFILE_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.setCustomerArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        targetStatus: MASTER_DATA_STATUSES.ARCHIVED,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { customer: result.customer });
    }
  );

  fastify.post(
    '/master-data/customers/:id/restore',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.CUSTOMERS_PROFILE_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.setCustomerArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        targetStatus: MASTER_DATA_STATUSES.ACTIVE,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { customer: result.customer });
    }
  );

  fastify.get(
    '/master-data/suppliers',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SUPPLIERS_PROFILE_VIEW),
        validateRequest({ query: masterDataListQuerySchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.listSuppliers({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        query: request.query
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/suppliers',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SUPPLIERS_PROFILE_CREATE),
        validateRequest({ body: createSupplierSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.createSupplier({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        input: request.body,
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendCreated(reply, request, { supplier: result.supplier });
    }
  );

  fastify.get(
    '/master-data/suppliers/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SUPPLIERS_PROFILE_VIEW),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.getSupplier({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { supplier: result.supplier });
    }
  );

  fastify.patch(
    '/master-data/suppliers/:id',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SUPPLIERS_PROFILE_EDIT),
        validateRequest({ params: uuidParamSchema, body: updateSupplierSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.updateSupplier({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        input: request.body,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { supplier: result.supplier });
    }
  );

  fastify.post(
    '/master-data/suppliers/:id/archive',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SUPPLIERS_PROFILE_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.setSupplierArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        targetStatus: MASTER_DATA_STATUSES.ARCHIVED,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { supplier: result.supplier });
    }
  );

  fastify.post(
    '/master-data/suppliers/:id/restore',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requirePermission(PERMISSIONS.SUPPLIERS_PROFILE_ARCHIVE),
        validateRequest({ params: uuidParamSchema })
      ]
    },
    async (request, reply) => {
      const result = await masterDataService.setSupplierArchiveState({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        id: request.params.id,
        targetStatus: MASTER_DATA_STATUSES.ACTIVE,
        ifMatch: request.headers[API_HEADERS.IF_MATCH],
        context: requestMeta(request)
      });
      reply.header(API_HEADERS.ETAG, result.etag);
      return sendSuccess(reply, request, { supplier: result.supplier });
    }
  );

  // -------------------------------------------------------------------------
  // Duplicate Detection & Bulk Import Validation
  // -------------------------------------------------------------------------

  fastify.post(
    '/master-data/duplicates/check',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requireAnyPermission([
          PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
          PERMISSIONS.PRODUCTS_CATALOG_VIEW,
          PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
          PERMISSIONS.SUPPLIERS_PROFILE_VIEW
        ]),
        validateRequest({ body: duplicateCheckSchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.checkDuplicates({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        input: request.body
      });
      return sendSuccess(reply, request, data);
    }
  );

  fastify.post(
    '/master-data/imports',
    {
      preHandler: [
        requireAuth,
        requireTenant,
        requireAnyPermission([
          PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE,
          PERMISSIONS.PRODUCTS_CATALOG_IMPORT,
          PERMISSIONS.CUSTOMERS_PROFILE_IMPORT,
          PERMISSIONS.SUPPLIERS_PROFILE_IMPORT
        ]),
        validateRequest({ body: masterDataImportSchema })
      ]
    },
    async (request, reply) => {
      const data = await masterDataService.processImportBatch({
        pool: ensurePool(pool, request),
        tenantContext: request.tenantContext,
        tenantCache,
        input: request.body,
        context: requestMeta(request)
      });
      return sendSuccess(reply, request, data);
    }
  );
}

module.exports = { registerMasterDataRoutes };
