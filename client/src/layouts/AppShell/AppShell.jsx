'use client';

import { useEffect, useMemo, useState } from 'react';
import { OfflineBanner } from '../../components/feedback/StatePanel';
import { ToastViewport } from '../../components/feedback/ToastViewport';
import { CommandPalette } from '../../components/navigation/CommandPalette';
import { useAuth } from '../../hooks/useAuth';
import { useOfflineStatus } from '../../hooks/useOfflineStatus';
import { useOrganization } from '../../hooks/useOrganization';
import {
  filterNavigationSections,
  flattenNavigationCommands
} from '../../navigation/navigationFilter';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import styles from './AppShell.module.css';

export function AppShell({ children }) {
  const { isAuthenticated } = useAuth();
  const { activeOrganization, hasActiveOrganization, permissionSnapshot } = useOrganization();
  const { isOffline, lastErrorMessage, checkConnectivity, checkingHealth } = useOfflineStatus();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);

  const visibleSections = useMemo(
    () =>
      filterNavigationSections({
        permissionSnapshot,
        hasActiveOrganization
      }),
    [permissionSnapshot, hasActiveOrganization]
  );

  const commands = useMemo(() => flattenNavigationCommands(visibleSections), [visibleSections]);

  useEffect(() => {
    function onKeyDown(event) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setCommandPaletteOpen((prev) => !prev);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <div className={styles.shellRoot}>
      <a href="#main-content" className="srOnly">
        Skip to workspace content
      </a>

      <TopBar
        onToggleMobileNav={() => setMobileMenuOpen((prev) => !prev)}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
      />

      {isOffline ? (
        <OfflineBanner
          message={lastErrorMessage}
          onRetry={checkConnectivity}
          checking={checkingHealth}
        />
      ) : null}

      <div className={styles.workspaceBody}>
        {isAuthenticated ? (
          <Sidebar
            sections={visibleSections}
            collapsed={sidebarCollapsed}
            mobileOpen={mobileMenuOpen}
            onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
            onCloseMobile={() => setMobileMenuOpen(false)}
          />
        ) : null}

        <div className={styles.mainColumn}>
          <main id="main-content" className={styles.mainContent}>
            {children}
          </main>

          <footer className={styles.statusBar}>
            <span>
              {activeOrganization
                ? `Active Tenant: ${activeOrganization.name} (${activeOrganization.defaultCurrency} · ${activeOrganization.timezone})`
                : 'No active organization bound'}
            </span>
            <span>Security Model: Default-Deny RBAC + ABAC · UI visibility is UX-only</span>
          </footer>
        </div>
      </div>

      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        commands={commands}
        hasActiveOrganization={hasActiveOrganization}
      />
      <ToastViewport />
    </div>
  );
}
