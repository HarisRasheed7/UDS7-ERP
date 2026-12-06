'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { StatusBadge } from '../../components/common/StatusBadge';
import { useAuth } from '../../hooks/useAuth';
import { useNotifications } from '../../hooks/useNotifications';
import { useOfflineStatus } from '../../hooks/useOfflineStatus';
import { useOrganization } from '../../hooks/useOrganization';
import { useTheme } from '../../hooks/useTheme';
import { getUnreadCount } from '../../services/notificationService';
import styles from './AppShell.module.css';

export function TopBar({ onToggleMobileNav, onOpenCommandPalette }) {
  const router = useRouter();
  const { user, logout, isAuthenticated } = useAuth();
  const {
    organizations,
    activeOrganization,
    activeScope,
    companies,
    branches,
    switchOrganization,
    selectHierarchyScope
  } = useOrganization();
  const { isOffline } = useOfflineStatus();
  const { theme, resolvedColorMode, availableThemes, setTheme, toggleTheme, density, setDensity } =
    useTheme();
  const { success, error: notifyError } = useNotifications();
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    let active = true;
    async function syncUnread() {
      if (!isAuthenticated || !activeOrganization?.id) {
        if (active) setUnreadCount(0);
        return;
      }
      try {
        const res = await getUnreadCount();
        if (active) setUnreadCount(res.data?.unreadCount || 0);
      } catch {
        // Ignore gracefully when notification view permission or offline state blocks count
      }
    }
    syncUnread();
    return () => {
      active = false;
    };
  }, [isAuthenticated, activeOrganization?.id]);

  async function handleOrganizationChange(event) {
    const nextOrgId = event.target.value;
    if (!nextOrgId || nextOrgId === activeOrganization?.id) return;
    setSwitchingOrg(true);
    try {
      await switchOrganization({ organizationId: nextOrgId });
      success('Organization switched', 'Active tenant context and RBAC grants synchronized.');
    } catch (err) {
      notifyError('Unable to switch organization', err.message);
    } finally {
      setSwitchingOrg(false);
    }
  }

  async function handleCompanyChange(event) {
    const nextCompanyId = event.target.value || null;
    try {
      await selectHierarchyScope({ companyId: nextCompanyId, branchId: null });
    } catch (err) {
      notifyError('Unable to update company scope', err.message);
    }
  }

  async function handleBranchChange(event) {
    const nextBranchId = event.target.value || null;
    try {
      await selectHierarchyScope({
        companyId: activeScope?.companyId || null,
        branchId: nextBranchId
      });
    } catch (err) {
      notifyError('Unable to update branch scope', err.message);
    }
  }

  async function handleSignOut() {
    await logout();
    router.push('/login');
  }

  const visibleBranches = activeScope?.companyId
    ? branches.filter((b) => b.company_id === activeScope.companyId)
    : branches;

  return (
    <header className={styles.topBar}>
      <div className={styles.topBarLeft}>
        <button
          type="button"
          className={styles.menuToggleBtn}
          aria-label="Toggle navigation drawer"
          onClick={onToggleMobileNav}
        >
          Menu
        </button>

        <Link href="/" className={styles.brandMark}>
          <span className={styles.brandBadge} aria-hidden="true">
            ERP
          </span>
          <span>Platform Shell</span>
        </Link>

        {isAuthenticated && organizations.length > 0 ? (
          <div className={styles.contextGroup}>
            <label htmlFor="org-switcher" className="srOnly">
              Active Organization
            </label>
            <select
              id="org-switcher"
              className={styles.contextSelect}
              value={activeOrganization?.id || ''}
              disabled={switchingOrg}
              onChange={handleOrganizationChange}
            >
              {!activeOrganization?.id ? <option value="">Select Organization...</option> : null}
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name} ({org.code})
                </option>
              ))}
            </select>

            {companies.length > 0 ? (
              <>
                <label htmlFor="company-scope-switcher" className="srOnly">
                  Active Company Scope
                </label>
                <select
                  id="company-scope-switcher"
                  className={styles.contextSelect}
                  value={activeScope?.companyId || ''}
                  onChange={handleCompanyChange}
                >
                  <option value="">All Companies</option>
                  {companies.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} ({c.code})
                    </option>
                  ))}
                </select>
              </>
            ) : null}

            {visibleBranches.length > 0 ? (
              <>
                <label htmlFor="branch-scope-switcher" className="srOnly">
                  Active Branch Scope
                </label>
                <select
                  id="branch-scope-switcher"
                  className={styles.contextSelect}
                  value={activeScope?.branchId || ''}
                  onChange={handleBranchChange}
                >
                  <option value="">All Branches</option>
                  {visibleBranches.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name} ({b.code})
                    </option>
                  ))}
                </select>
              </>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={styles.topBarRight}>
        <button type="button" className={styles.commandTrigger} onClick={onOpenCommandPalette}>
          <span>Quick Search</span>
          <span className={styles.kbd}>Ctrl K</span>
        </button>

        <StatusBadge
          label={isOffline ? 'Offline' : 'Online'}
          variant={isOffline ? 'warning' : 'success'}
          showDot
        />

        <label htmlFor="topbar-theme-select" className="srOnly">
          Platform Theme Palette
        </label>
        <select
          id="topbar-theme-select"
          className={styles.contextSelect}
          value={theme}
          onChange={(e) => setTheme(e.target.value)}
          title="Select platform theme palette"
        >
          {availableThemes.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </select>

        <button
          type="button"
          className={styles.iconActionBtn}
          onClick={toggleTheme}
          title="Switch light / dark appearance mode"
        >
          {resolvedColorMode === 'dark' ? 'Light' : 'Dark'}
        </button>

        <button
          type="button"
          className={styles.iconActionBtn}
          onClick={() => setDensity(density === 'comfortable' ? 'compact' : 'comfortable')}
          title="Toggle enterprise spacing density"
        >
          {density === 'comfortable' ? 'Compact' : 'Standard'}
        </button>

        {isAuthenticated ? (
          <>
            <Link
              href="/notifications"
              className={styles.notifBellLink}
              aria-label="Open Notifications Center"
            >
              <span>Alerts</span>
              {unreadCount > 0 ? (
                <span className={styles.notifCountBadge}>{unreadCount}</span>
              ) : null}
            </Link>
            <Link href="/settings/security" className={styles.userChip}>
              {user?.fullName || user?.email || 'Account'}
            </Link>
            <button type="button" className={styles.iconActionBtn} onClick={handleSignOut}>
              Sign Out
            </button>
          </>
        ) : (
          <Link href="/login" className={styles.iconActionBtn}>
            Sign In
          </Link>
        )}
      </div>
    </header>
  );
}
