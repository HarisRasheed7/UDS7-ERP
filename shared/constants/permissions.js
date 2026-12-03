'use strict';

const PERMISSION_CODE_RE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

const PERMISSION_SCOPES = Object.freeze({
  ORGANIZATION: 'ORGANIZATION',
  COMPANY: 'COMPANY',
  BRANCH: 'BRANCH',
  DEPARTMENT: 'DEPARTMENT',
  WAREHOUSE: 'WAREHOUSE',
  LOCATION: 'LOCATION',
  OWNED: 'OWNED'
});

const PERMISSION_EFFECTS = Object.freeze({
  ALLOW: 'ALLOW',
  DENY: 'DENY'
});

const PERMISSIONS = Object.freeze({
  ORGANIZATION_SETTINGS_VIEW: 'organization.settings.view',
  ORGANIZATION_SETTINGS_MANAGE: 'organization.settings.manage',
  ORGANIZATION_COMPANIES_VIEW: 'organization.companies.view',
  ORGANIZATION_COMPANIES_MANAGE: 'organization.companies.manage',
  ORGANIZATION_BRANCHES_VIEW: 'organization.branches.view',
  ORGANIZATION_BRANCHES_MANAGE: 'organization.branches.manage',
  ORGANIZATION_DEPARTMENTS_VIEW: 'organization.departments.view',
  ORGANIZATION_DEPARTMENTS_MANAGE: 'organization.departments.manage',
  ORGANIZATION_LOCATIONS_VIEW: 'organization.locations.view',
  ORGANIZATION_LOCATIONS_MANAGE: 'organization.locations.manage',
  ORGANIZATION_FISCAL_VIEW: 'organization.fiscal.view',
  ORGANIZATION_FISCAL_MANAGE: 'organization.fiscal.manage',
  ORGANIZATION_MEMBERS_VIEW: 'organization.members.view',
  ORGANIZATION_MEMBERS_MANAGE: 'organization.members.manage',
  ORGANIZATION_HIERARCHY_EXPORT: 'organization.hierarchy.export',
  USERS_ROLES_VIEW: 'users.roles.view',
  USERS_ROLES_MANAGE: 'users.roles.manage',
  USERS_ROLES_ASSIGN: 'users.roles.assign',
  USERS_PERMISSIONS_PREVIEW: 'users.permissions.preview',
  AUDIT_LOGS_VIEW: 'audit.logs.view',
  AUDIT_LOGS_EXPORT: 'audit.logs.export',
  FINANCE_JOURNAL_VIEW: 'finance.journal.view',
  FINANCE_JOURNAL_CREATE: 'finance.journal.create',
  FINANCE_JOURNAL_EDIT: 'finance.journal.edit',
  FINANCE_JOURNAL_APPROVE: 'finance.journal.approve',
  FINANCE_JOURNAL_POST: 'finance.journal.post',
  FINANCE_JOURNAL_REVERSE: 'finance.journal.reverse',
  FINANCE_PAYMENT_CREATE: 'finance.payment.create',
  FINANCE_PAYMENT_APPROVE: 'finance.payment.approve',
  PURCHASE_ORDER_VIEW: 'purchase.order.view',
  PURCHASE_ORDER_CREATE: 'purchase.order.create',
  PURCHASE_ORDER_APPROVE: 'purchase.order.approve',
  INVENTORY_STOCK_VIEW: 'inventory.stock.view',
  INVENTORY_STOCK_ADJUST: 'inventory.stock.adjust',
  INVENTORY_ADJUSTMENT_APPROVE: 'inventory.adjustment.approve',
  MASTER_DATA_REFERENCE_VIEW: 'master_data.reference.view',
  MASTER_DATA_REFERENCE_MANAGE: 'master_data.reference.manage',
  PRODUCTS_CATALOG_VIEW: 'products.catalog.view',
  PRODUCTS_CATALOG_CREATE: 'products.catalog.create',
  PRODUCTS_CATALOG_EDIT: 'products.catalog.edit',
  PRODUCTS_CATALOG_ARCHIVE: 'products.catalog.archive',
  PRODUCTS_CATALOG_IMPORT: 'products.catalog.import',
  PRODUCTS_PRICE_MANAGE: 'products.price.manage',
  PRODUCTS_COST_VIEW: 'products.cost.view',
  PRODUCTS_COST_EDIT: 'products.cost.edit',
  CUSTOMERS_PROFILE_VIEW: 'customers.profile.view',
  CUSTOMERS_PROFILE_CREATE: 'customers.profile.create',
  CUSTOMERS_PROFILE_EDIT: 'customers.profile.edit',
  CUSTOMERS_PROFILE_ARCHIVE: 'customers.profile.archive',
  CUSTOMERS_PROFILE_IMPORT: 'customers.profile.import',
  SUPPLIERS_PROFILE_VIEW: 'suppliers.profile.view',
  SUPPLIERS_PROFILE_CREATE: 'suppliers.profile.create',
  SUPPLIERS_PROFILE_EDIT: 'suppliers.profile.edit',
  SUPPLIERS_PROFILE_ARCHIVE: 'suppliers.profile.archive',
  SUPPLIERS_PROFILE_IMPORT: 'suppliers.profile.import'
});

const ALL_PERMISSION_CODES = Object.freeze(Object.values(PERMISSIONS));

const DEFAULT_SYSTEM_ROLES = Object.freeze({
  OWNER: Object.freeze({
    code: 'OWNER',
    name: 'Organization Owner',
    description: 'Full administrative and operational authority across the organization.',
    permissions: ALL_PERMISSION_CODES
  }),
  ORG_ADMIN: Object.freeze({
    code: 'ORG_ADMIN',
    name: 'Organization Administrator',
    description: 'Manages organization structure, memberships, roles, and audit trail.',
    permissions: Object.freeze([
      PERMISSIONS.ORGANIZATION_SETTINGS_VIEW,
      PERMISSIONS.ORGANIZATION_SETTINGS_MANAGE,
      PERMISSIONS.ORGANIZATION_COMPANIES_VIEW,
      PERMISSIONS.ORGANIZATION_COMPANIES_MANAGE,
      PERMISSIONS.ORGANIZATION_BRANCHES_VIEW,
      PERMISSIONS.ORGANIZATION_BRANCHES_MANAGE,
      PERMISSIONS.ORGANIZATION_DEPARTMENTS_VIEW,
      PERMISSIONS.ORGANIZATION_DEPARTMENTS_MANAGE,
      PERMISSIONS.ORGANIZATION_LOCATIONS_VIEW,
      PERMISSIONS.ORGANIZATION_LOCATIONS_MANAGE,
      PERMISSIONS.ORGANIZATION_FISCAL_VIEW,
      PERMISSIONS.ORGANIZATION_FISCAL_MANAGE,
      PERMISSIONS.ORGANIZATION_MEMBERS_VIEW,
      PERMISSIONS.ORGANIZATION_MEMBERS_MANAGE,
      PERMISSIONS.ORGANIZATION_HIERARCHY_EXPORT,
      PERMISSIONS.USERS_ROLES_VIEW,
      PERMISSIONS.USERS_ROLES_MANAGE,
      PERMISSIONS.USERS_ROLES_ASSIGN,
      PERMISSIONS.USERS_PERMISSIONS_PREVIEW,
      PERMISSIONS.AUDIT_LOGS_VIEW,
      PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
      PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE,
      PERMISSIONS.PRODUCTS_CATALOG_VIEW,
      PERMISSIONS.PRODUCTS_CATALOG_CREATE,
      PERMISSIONS.PRODUCTS_CATALOG_EDIT,
      PERMISSIONS.PRODUCTS_CATALOG_ARCHIVE,
      PERMISSIONS.PRODUCTS_CATALOG_IMPORT,
      PERMISSIONS.PRODUCTS_PRICE_MANAGE,
      PERMISSIONS.PRODUCTS_COST_VIEW,
      PERMISSIONS.PRODUCTS_COST_EDIT,
      PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
      PERMISSIONS.CUSTOMERS_PROFILE_CREATE,
      PERMISSIONS.CUSTOMERS_PROFILE_EDIT,
      PERMISSIONS.CUSTOMERS_PROFILE_ARCHIVE,
      PERMISSIONS.CUSTOMERS_PROFILE_IMPORT,
      PERMISSIONS.SUPPLIERS_PROFILE_VIEW,
      PERMISSIONS.SUPPLIERS_PROFILE_CREATE,
      PERMISSIONS.SUPPLIERS_PROFILE_EDIT,
      PERMISSIONS.SUPPLIERS_PROFILE_ARCHIVE,
      PERMISSIONS.SUPPLIERS_PROFILE_IMPORT
    ])
  }),
  FINANCE_MANAGER: Object.freeze({
    code: 'FINANCE_MANAGER',
    name: 'Finance Manager',
    description: 'Manages journals, payments, fiscal calendars, and accounting controls.',
    permissions: Object.freeze([
      PERMISSIONS.ORGANIZATION_SETTINGS_VIEW,
      PERMISSIONS.ORGANIZATION_COMPANIES_VIEW,
      PERMISSIONS.ORGANIZATION_FISCAL_VIEW,
      PERMISSIONS.ORGANIZATION_FISCAL_MANAGE,
      PERMISSIONS.FINANCE_JOURNAL_VIEW,
      PERMISSIONS.FINANCE_JOURNAL_CREATE,
      PERMISSIONS.FINANCE_JOURNAL_EDIT,
      PERMISSIONS.FINANCE_JOURNAL_APPROVE,
      PERMISSIONS.FINANCE_JOURNAL_POST,
      PERMISSIONS.FINANCE_JOURNAL_REVERSE,
      PERMISSIONS.FINANCE_PAYMENT_CREATE,
      PERMISSIONS.FINANCE_PAYMENT_APPROVE,
      PERMISSIONS.AUDIT_LOGS_VIEW,
      PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
      PERMISSIONS.MASTER_DATA_REFERENCE_MANAGE,
      PERMISSIONS.PRODUCTS_CATALOG_VIEW,
      PERMISSIONS.PRODUCTS_COST_VIEW,
      PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
      PERMISSIONS.SUPPLIERS_PROFILE_VIEW
    ])
  }),
  INVENTORY_OPERATOR: Object.freeze({
    code: 'INVENTORY_OPERATOR',
    name: 'Inventory Operator',
    description: 'Views branch/warehouse stock and prepares inventory adjustments.',
    permissions: Object.freeze([
      PERMISSIONS.ORGANIZATION_BRANCHES_VIEW,
      PERMISSIONS.ORGANIZATION_LOCATIONS_VIEW,
      PERMISSIONS.INVENTORY_STOCK_VIEW,
      PERMISSIONS.INVENTORY_STOCK_ADJUST,
      PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
      PERMISSIONS.PRODUCTS_CATALOG_VIEW,
      PERMISSIONS.SUPPLIERS_PROFILE_VIEW
    ])
  }),
  VIEWER: Object.freeze({
    code: 'VIEWER',
    name: 'Read-Only Viewer',
    description: 'Read-only access to organization hierarchy and operational views.',
    permissions: Object.freeze([
      PERMISSIONS.ORGANIZATION_SETTINGS_VIEW,
      PERMISSIONS.ORGANIZATION_COMPANIES_VIEW,
      PERMISSIONS.ORGANIZATION_BRANCHES_VIEW,
      PERMISSIONS.ORGANIZATION_DEPARTMENTS_VIEW,
      PERMISSIONS.ORGANIZATION_LOCATIONS_VIEW,
      PERMISSIONS.ORGANIZATION_FISCAL_VIEW,
      PERMISSIONS.INVENTORY_STOCK_VIEW,
      PERMISSIONS.MASTER_DATA_REFERENCE_VIEW,
      PERMISSIONS.PRODUCTS_CATALOG_VIEW,
      PERMISSIONS.CUSTOMERS_PROFILE_VIEW,
      PERMISSIONS.SUPPLIERS_PROFILE_VIEW
    ])
  })
});

const DEFAULT_SOD_POLICIES = Object.freeze([
  Object.freeze({
    code: 'SOD_JOURNAL_MAKER_CHECKER',
    name: 'Journal Entry Maker Cannot Self-Approve',
    permissionA: PERMISSIONS.FINANCE_JOURNAL_CREATE,
    permissionB: PERMISSIONS.FINANCE_JOURNAL_APPROVE,
    enforceMakerChecker: true,
    enforcementMode: 'BLOCK'
  }),
  Object.freeze({
    code: 'SOD_PAYMENT_MAKER_CHECKER',
    name: 'Payment Preparer Cannot Self-Approve',
    permissionA: PERMISSIONS.FINANCE_PAYMENT_CREATE,
    permissionB: PERMISSIONS.FINANCE_PAYMENT_APPROVE,
    enforceMakerChecker: true,
    enforcementMode: 'BLOCK'
  }),
  Object.freeze({
    code: 'SOD_PO_MAKER_CHECKER',
    name: 'Purchase Order Creator Cannot Self-Approve',
    permissionA: PERMISSIONS.PURCHASE_ORDER_CREATE,
    permissionB: PERMISSIONS.PURCHASE_ORDER_APPROVE,
    enforceMakerChecker: true,
    enforcementMode: 'BLOCK'
  }),
  Object.freeze({
    code: 'SOD_INVENTORY_ADJUST_APPROVAL',
    name: 'Inventory Adjuster Cannot Self-Approve Valuation Adjustment',
    permissionA: PERMISSIONS.INVENTORY_STOCK_ADJUST,
    permissionB: PERMISSIONS.INVENTORY_ADJUSTMENT_APPROVE,
    enforceMakerChecker: true,
    enforcementMode: 'BLOCK'
  })
]);

module.exports = {
  PERMISSION_CODE_RE,
  PERMISSION_SCOPES,
  PERMISSION_EFFECTS,
  PERMISSIONS,
  ALL_PERMISSION_CODES,
  DEFAULT_SYSTEM_ROLES,
  DEFAULT_SOD_POLICIES
};
