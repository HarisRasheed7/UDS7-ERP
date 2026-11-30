'use client';

import { ThemeProvider } from './ThemeContext';
import { NotificationProvider } from './NotificationContext';
import { OfflineProvider } from './OfflineContext';
import { AuthProvider } from './AuthContext';
import { OrganizationProvider } from './OrganizationContext';

/**
 * Root client provider composition ordering theme, telemetry feedback, offline detection,
 * authenticated identity, and active multi-tenant RBAC context cleanly.
 */
export function AppProviders({ children }) {
  return (
    <ThemeProvider>
      <NotificationProvider>
        <OfflineProvider>
          <AuthProvider>
            <OrganizationProvider>{children}</OrganizationProvider>
          </AuthProvider>
        </OfflineProvider>
      </NotificationProvider>
    </ThemeProvider>
  );
}
