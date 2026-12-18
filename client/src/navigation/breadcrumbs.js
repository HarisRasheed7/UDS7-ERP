import { findRouteMeta } from '../config/routes.config';

const SEGMENT_LABELS = Object.freeze({
  organization: 'Organization Hierarchy',
  companies: 'Companies',
  branches: 'Branches',
  new: 'Provision Organization',
  'access-control': 'Roles & Access Control',
  'audit-logs': 'Audit Trail & Retention',
  settings: 'Organization Settings',
  security: 'Account Security',
  'design-system': 'Design System & Themes',
  modules: 'Modules',
  'master-data': 'Master Data Hub',
  products: 'Products & Catalog',
  customers: 'Customers Directory',
  suppliers: 'Suppliers Directory',
  documents: 'Document Library',
  configuration: 'Configuration & Registry',
  customization: 'Custom Fields & Forms',
  workflows: 'Workflow & Approvals',
  notifications: 'Notifications & Alerts',
  jobs: 'Background Jobs & Workers',
  search: 'Universal Search & Discovery',
  finance: 'Finance & Accounting',
  inventory: 'Inventory & Stock',
  warehouses: 'Warehouse & Location Management',
  purchasing: 'Purchasing & Procurement',
  procurement: 'Purchasing & Orders',
  sales: 'Sales & Fulfillment',
  pos: 'Point of Sale (POS)',
  crm: 'CRM & Pipeline',
  accounting: 'Accounting & General Ledger',
  receivables: 'Accounts Receivable & Collections',
  payables: 'Accounts Payable & Supplier Payments',
  banking: 'Cash, Banking & Payment Instruments'
});

/**
 * Resolves human-readable hierarchical breadcrumbs from the current Next.js pathname
 * and active organization/entity labels.
 *
 * @param {string} pathname
 * @param {{ organizationName?: string | null, entityLabel?: string | null }} [context]
 * @returns {Array<{ label: string, href: string, isCurrent: boolean }>}
 */
export function buildBreadcrumbs(pathname, context = {}) {
  const safePath = typeof pathname === 'string' && pathname.startsWith('/') ? pathname : '/';
  const orgTitle = context.organizationName || 'Workspace';

  const crumbs = [
    {
      label: orgTitle,
      href: '/',
      isCurrent: safePath === '/'
    }
  ];

  if (safePath === '/') {
    return crumbs;
  }

  const segments = safePath.split('/').filter(Boolean);
  let cumulativePath = '';

  segments.forEach((segment, index) => {
    cumulativePath += `/${segment}`;
    const isLast = index === segments.length - 1;

    // Group container segment "/modules" resolves cleanly to workspace root instead of an empty hub
    const resolvedHref = cumulativePath === '/modules' ? '/' : cumulativePath;
    const routeMeta = findRouteMeta(cumulativePath);

    let label = SEGMENT_LABELS[segment];
    if (!label && isLast && context.entityLabel) {
      label = context.entityLabel;
    } else if (!label && routeMeta) {
      label = routeMeta.title;
    } else if (!label) {
      label = segment.length > 16 ? `Record ${segment.slice(0, 8)}` : segment;
    }

    crumbs.push({
      label,
      href: resolvedHref,
      isCurrent: isLast
    });
  });

  return crumbs;
}
