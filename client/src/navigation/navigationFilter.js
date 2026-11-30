import { NAVIGATION_SECTIONS } from '../config/navigation.config';
import { hasClientPermissions } from '../permissions/permissionEvaluator';

/**
 * Filters navigation sections and nested children against effective permissions and
 * organization activation state. Empty sections collapse cleanly so operators never
 * see dead section headers.
 *
 * @param {{
 *   sections?: Array<object>,
 *   permissionSnapshot: object | null,
 *   hasActiveOrganization: boolean
 * }} params
 * @returns {Array<object>}
 */
export function filterNavigationSections({
  sections = NAVIGATION_SECTIONS,
  permissionSnapshot,
  hasActiveOrganization
}) {
  return sections
    .map((section) => {
      const visibleItems = (section.items || [])
        .filter((item) => {
          if (item.requiresOrg && !hasActiveOrganization) {
            return false;
          }
          return hasClientPermissions(permissionSnapshot, item.anyPermissions, { mode: 'any' });
        })
        .map((item) => {
          if (!Array.isArray(item.children)) {
            return item;
          }
          const visibleChildren = item.children.filter((child) => {
            if (child.requiresOrg && !hasActiveOrganization) {
              return false;
            }
            return hasClientPermissions(permissionSnapshot, child.anyPermissions, { mode: 'any' });
          });
          return { ...item, children: visibleChildren };
        });

      return { ...section, items: visibleItems };
    })
    .filter((section) => section.items.length > 0);
}

/**
 * Flattens permitted navigation items for the Ctrl+K Command Palette & quick jump list.
 * @param {Array<object>} filteredSections
 * @returns {Array<{ id: string, label: string, href: string, sectionLabel: string, description: string }>}
 */
export function flattenNavigationCommands(filteredSections = []) {
  const flat = [];
  for (const section of filteredSections) {
    for (const item of section.items || []) {
      flat.push({
        id: item.id,
        label: item.label,
        href: item.href,
        sectionLabel: section.label,
        description: item.description || item.href
      });
      for (const child of item.children || []) {
        flat.push({
          id: child.id,
          label: `${item.label} / ${child.label}`,
          href: child.href,
          sectionLabel: section.label,
          description: child.href
        });
      }
    }
  }
  return flat;
}
