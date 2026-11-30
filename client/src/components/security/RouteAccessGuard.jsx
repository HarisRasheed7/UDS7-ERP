'use client';

import Link from 'next/link';
import { useAuth } from '../../hooks/useAuth';
import { useOrganization } from '../../hooks/useOrganization';
import { usePermissions } from '../../hooks/usePermissions';
import { EmptyState, ErrorRetryState, ForbiddenState, LoadingState } from '../feedback/StatePanel';
import styles from '../feedback/StatePanel.module.css';

/**
 * Page-level security & workspace state resolver enforcing consistent UI feedback across
 * Loading, Unauthenticated, Unprovisioned Organization, Forbidden (403), and Error/Retry.
 */
export function RouteAccessGuard({
  requiresAuth = true,
  requiresOrg = true,
  anyPermissions = [],
  allPermissions = [],
  title = 'Workspace Access',
  unauthenticatedFallback = null,
  children
}) {
  const auth = useAuth();
  const org = useOrganization();
  const { canAny, canAll } = usePermissions();

  if (requiresAuth && auth.status === 'loading') {
    return (
      <LoadingState
        title={`Loading ${title}`}
        description="Verifying session identity and security posture..."
      />
    );
  }

  if (requiresAuth && auth.status === 'error') {
    return (
      <ErrorRetryState
        title="Unable to verify session"
        error={auth.error}
        onRetry={auth.refreshAuth}
      />
    );
  }

  if (requiresAuth && auth.status !== 'authenticated') {
    if (unauthenticatedFallback) {
      return unauthenticatedFallback;
    }

    return (
      <EmptyState
        eyebrow="Authentication Required"
        title={`Sign in to access ${title}`}
        description="Your session is not active or has expired. Sign in with your platform credentials to load tenant data."
        primaryAction={
          <Link href="/login" className={styles.primaryButton}>
            Sign In
          </Link>
        }
        secondaryAction={
          <Link href="/register" className={styles.secondaryButton}>
            Create Account
          </Link>
        }
      />
    );
  }

  if (requiresOrg) {
    if (org.status === 'loading' || org.status === 'idle') {
      return (
        <LoadingState
          title={`Loading ${title}`}
          description="Resolving organization hierarchy, companies, and effective RBAC permissions..."
        />
      );
    }

    if (org.status === 'no-organization') {
      return (
        <EmptyState
          eyebrow="Organization Onboarding"
          title="No active organization workspace found"
          description="Provision your first organization to initialize a default legal entity, headquarters branch, fiscal year calendar, and owner roles."
          primaryAction={
            <Link href="/organization/new" className={styles.primaryButton}>
              Provision New Organization
            </Link>
          }
          secondaryAction={
            <Link href="/settings/security" className={styles.secondaryButton}>
              Account Security
            </Link>
          }
        />
      );
    }

    if (org.status === 'forbidden') {
      return <ForbiddenState requiredPermission={anyPermissions[0] || allPermissions[0] || null} />;
    }

    if (org.status === 'error') {
      return (
        <ErrorRetryState
          title="Unable to resolve organization workspace"
          error={org.error}
          onRetry={org.refreshOrganization}
        />
      );
    }
  }

  const requiredLabel =
    (Array.isArray(allPermissions) && allPermissions[0]) ||
    (Array.isArray(anyPermissions) && anyPermissions[0]) ||
    null;

  if (Array.isArray(allPermissions) && allPermissions.length > 0 && !canAll(allPermissions)) {
    return <ForbiddenState requiredPermission={requiredLabel} />;
  }

  if (Array.isArray(anyPermissions) && anyPermissions.length > 0 && !canAny(anyPermissions)) {
    return <ForbiddenState requiredPermission={requiredLabel} />;
  }

  return children;
}
