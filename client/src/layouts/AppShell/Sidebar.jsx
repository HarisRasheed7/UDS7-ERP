'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import styles from './AppShell.module.css';

function isRouteActive(pathname, href) {
  if (href === '/') {
    return pathname === '/';
  }
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function Sidebar({
  sections = [],
  collapsed = false,
  mobileOpen = false,
  onToggleCollapse,
  onCloseMobile
}) {
  const pathname = usePathname();

  return (
    <>
      {mobileOpen ? (
        <button
          type="button"
          className={styles.mobileBackdrop}
          aria-label="Close navigation menu"
          onClick={onCloseMobile}
        />
      ) : null}

      <aside
        className={`${styles.sidebar} ${collapsed ? styles.sidebarCollapsed : ''} ${
          mobileOpen ? styles.sidebarMobileOpen : ''
        }`}
        aria-label="Primary Sidebar Navigation"
      >
        <nav className={styles.sidebarNav}>
          {sections.map((section) => (
            <div key={section.id}>
              {!collapsed ? <p className={styles.sectionLabel}>{section.label}</p> : null}
              <ul className={styles.navList}>
                {section.items.map((item) => {
                  const active = isRouteActive(pathname, item.href);
                  return (
                    <li key={item.id}>
                      <Link
                        href={item.href}
                        className={`${styles.navLink} ${active ? styles.navLinkActive : ''}`}
                        title={collapsed ? item.label : undefined}
                        onClick={onCloseMobile}
                      >
                        <span className={styles.navCode} aria-hidden="true">
                          {item.shortCode}
                        </span>
                        {!collapsed ? <span>{item.label}</span> : null}
                      </Link>
                      {!collapsed && Array.isArray(item.children) && item.children.length > 0 ? (
                        <ul className={styles.subNavList}>
                          {item.children.map((child) => (
                            <li key={child.id}>
                              <Link
                                href={child.href}
                                className={styles.subNavLink}
                                onClick={onCloseMobile}
                              >
                                {child.label}
                              </Link>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>

        <div className={styles.sidebarFooter}>
          <button
            type="button"
            className={styles.collapseBtn}
            onClick={onToggleCollapse}
            aria-expanded={!collapsed}
          >
            {collapsed ? '»' : '« Collapse Rail'}
          </button>
        </div>
      </aside>
    </>
  );
}
