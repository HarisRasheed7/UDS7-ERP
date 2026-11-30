'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  ErrorRetryState,
  LoadingState,
  RouteAccessGuard,
  StatusBadge,
  ValidationSummary
} from '../../../components';
import { useAuth } from '../../../hooks/useAuth';
import { useNotifications } from '../../../hooks/useNotifications';
import { SettingsWorkspaceTemplate } from '../../../layouts';
import { authService } from '../../../services';
import styles from '../../workspace.module.css';

const { changePasswordSchema, mfaCodeVerifySchema } = shared;

const SECURITY_SECTIONS = [
  { id: 'sessions', label: 'Active Sessions' },
  { id: 'password', label: 'Password Rotation' },
  { id: 'mfa', label: 'Multi-Factor Auth (TOTP)' }
];

function SecuritySettingsBody() {
  const { user, refreshAuth } = useAuth();
  const { success, error: notifyError } = useNotifications();
  const [activeSection, setActiveSection] = useState('sessions');

  const [sessions, setSessions] = useState([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessionsError, setSessionsError] = useState(null);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [passwordError, setPasswordError] = useState(null);
  const [changingPassword, setChangingPassword] = useState(false);

  const [mfaSetupData, setMfaSetupData] = useState(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaDisablePassword, setMfaDisablePassword] = useState('');
  const [mfaError, setMfaError] = useState(null);
  const [mfaWorking, setMfaWorking] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    setSessionsError(null);
    try {
      const list = await authService.listActiveSessions();
      setSessions(list);
    } catch (err) {
      setSessionsError(err);
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    loadSessions();
  }, [loadSessions]);

  async function handleRevokeSession(sessionId) {
    try {
      await authService.revokeSessionById(sessionId);
      success('Session revoked', 'Token family and session cookie invalidated.');
      await loadSessions();
    } catch (err) {
      notifyError('Unable to revoke session', err.message);
    }
  }

  async function handleChangePassword(event) {
    event.preventDefault();
    setPasswordError(null);

    const parsed = changePasswordSchema.safeParse({ currentPassword, newPassword });
    if (!parsed.success) {
      setPasswordError({
        message: 'Check your current and new password requirements.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setChangingPassword(true);
    try {
      await authService.changePassword(parsed.data);
      setCurrentPassword('');
      setNewPassword('');
      success('Password rotated', 'Other active sessions revoked cleanly.');
      await loadSessions();
    } catch (err) {
      setPasswordError({
        message: err.message || 'Password rotation failed.',
        details: err.details || []
      });
    } finally {
      setChangingPassword(false);
    }
  }

  async function handleBeginMfa() {
    setMfaError(null);
    setMfaWorking(true);
    try {
      const setup = await authService.beginMfaSetup();
      setMfaSetupData(setup);
    } catch (err) {
      setMfaError({ message: err.message || 'Unable to start MFA setup.', details: [] });
    } finally {
      setMfaWorking(false);
    }
  }

  async function handleEnableMfa(event) {
    event.preventDefault();
    setMfaError(null);
    const parsed = mfaCodeVerifySchema.safeParse({ code: mfaCode });
    if (!parsed.success) {
      setMfaError({
        message: 'Enter the 6-digit code from your authenticator app.',
        details: parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }))
      });
      return;
    }

    setMfaWorking(true);
    try {
      await authService.enableMfa(parsed.data.code);
      setMfaSetupData(null);
      setMfaCode('');
      success('MFA enabled', 'Account now enforces two-factor verification on sign in.');
      await refreshAuth();
    } catch (err) {
      setMfaError({ message: err.message || 'Failed to enable MFA.', details: err.details || [] });
    } finally {
      setMfaWorking(false);
    }
  }

  async function handleDisableMfa(event) {
    event.preventDefault();
    setMfaError(null);
    setMfaWorking(true);
    try {
      await authService.disableMfa({ currentPassword: mfaDisablePassword, code: mfaCode });
      setMfaCode('');
      setMfaDisablePassword('');
      success('MFA disabled', 'Two-factor enforcement removed for this account.');
      await refreshAuth();
    } catch (err) {
      setMfaError({
        message: err.message || 'Failed to disable MFA.',
        details: err.details || []
      });
    } finally {
      setMfaWorking(false);
    }
  }

  return (
    <SettingsWorkspaceTemplate
      title="Account Security"
      subtitle={`Manage active rotating sessions, password security, and TOTP MFA for ${user?.email || 'your account'}.`}
      statusBadge={
        <StatusBadge
          label={user?.mfaEnabled ? 'MFA Protected' : 'Single-Factor'}
          variant={user?.mfaEnabled ? 'success' : 'warning'}
          showDot
        />
      }
      sections={SECURITY_SECTIONS}
      activeSectionId={activeSection}
      onSelectSection={setActiveSection}
    >
      {activeSection === 'sessions' ? (
        loadingSessions ? (
          <LoadingState title="Loading Active Sessions" />
        ) : sessionsError ? (
          <ErrorRetryState
            title="Failed to load sessions"
            error={sessionsError}
            onRetry={loadSessions}
          />
        ) : (
          <div className={styles.fieldStack}>
            <h2 className={styles.sectionHeading}>Authenticated Sessions ({sessions.length})</h2>
            <div className={styles.tableWrap}>
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th>Session ID</th>
                    <th>IP / Client</th>
                    <th>Expires</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((sess) => (
                    <tr key={sess.id}>
                      <td className={styles.mono}>
                        {sess.id.slice(0, 8)}{' '}
                        {sess.isCurrent ? <StatusBadge label="Current" variant="info" /> : null}
                      </td>
                      <td>{sess.ipAddress || 'Local / API'}</td>
                      <td className={styles.mono}>
                        {sess.expiresAt ? new Date(sess.expiresAt).toLocaleString() : '—'}
                      </td>
                      <td>
                        <button
                          type="button"
                          className={styles.dangerBtn}
                          onClick={() => handleRevokeSession(sess.id)}
                        >
                          Revoke
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )
      ) : null}

      {activeSection === 'password' ? (
        <form className={styles.fieldStack} onSubmit={handleChangePassword} noValidate>
          <h2 className={styles.sectionHeading}>Change Password</h2>
          {passwordError ? (
            <ValidationSummary message={passwordError.message} details={passwordError.details} />
          ) : null}

          <div className={styles.fieldGroup}>
            <label htmlFor="sec-current-pw" className={styles.label}>
              Current Password
            </label>
            <input
              id="sec-current-pw"
              type="password"
              className={styles.input}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="sec-new-pw" className={styles.label}>
              New Strong Password
            </label>
            <input
              id="sec-new-pw"
              type="password"
              className={styles.input}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </div>

          <button type="submit" className={styles.primaryBtn} disabled={changingPassword}>
            {changingPassword ? 'Updating...' : 'Update Password & Revoke Other Sessions'}
          </button>
        </form>
      ) : null}

      {activeSection === 'mfa' ? (
        <div className={styles.fieldStack}>
          <h2 className={styles.sectionHeading}>Two-Factor Authenticator (TOTP)</h2>
          {mfaError ? (
            <ValidationSummary message={mfaError.message} details={mfaError.details} />
          ) : null}

          {user?.mfaEnabled ? (
            <form className={styles.fieldStack} onSubmit={handleDisableMfa} noValidate>
              <p className={styles.mutedCopy}>
                MFA is enabled on your account. Disabling requires your password and a valid TOTP or
                recovery code.
              </p>
              <div className={styles.fieldGroup}>
                <label htmlFor="mfa-disable-pw" className={styles.label}>
                  Current Password
                </label>
                <input
                  id="mfa-disable-pw"
                  type="password"
                  className={styles.input}
                  value={mfaDisablePassword}
                  onChange={(e) => setMfaDisablePassword(e.target.value)}
                  required
                />
              </div>
              <div className={styles.fieldGroup}>
                <label htmlFor="mfa-disable-code" className={styles.label}>
                  6-Digit TOTP / Recovery Code
                </label>
                <input
                  id="mfa-disable-code"
                  type="text"
                  className={styles.input}
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className={styles.dangerBtn} disabled={mfaWorking}>
                {mfaWorking ? 'Disabling...' : 'Disable MFA'}
              </button>
            </form>
          ) : mfaSetupData ? (
            <form className={styles.fieldStack} onSubmit={handleEnableMfa} noValidate>
              <p className={styles.mutedCopy}>
                Add the secret below to your authenticator app, then verify with a generated code:
              </p>
              <code className={styles.codePill}>Secret: {mfaSetupData.secret}</code>
              <div className={styles.fieldGroup}>
                <label htmlFor="mfa-enable-code" className={styles.label}>
                  Verification Code
                </label>
                <input
                  id="mfa-enable-code"
                  type="text"
                  className={styles.input}
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="123456"
                  required
                />
              </div>
              <button type="submit" className={styles.primaryBtn} disabled={mfaWorking}>
                {mfaWorking ? 'Verifying...' : 'Enable MFA'}
              </button>
            </form>
          ) : (
            <div>
              <p className={styles.mutedCopy} style={{ marginBottom: '12px' }}>
                Protect privileged financial and tenant operations with an authenticator app.
              </p>
              <button
                type="button"
                className={styles.primaryBtn}
                onClick={handleBeginMfa}
                disabled={mfaWorking}
              >
                {mfaWorking ? 'Preparing Setup...' : 'Begin TOTP Setup'}
              </button>
            </div>
          )}
        </div>
      ) : null}
    </SettingsWorkspaceTemplate>
  );
}

export default function SecuritySettingsPage() {
  return (
    <RouteAccessGuard requiresAuth requiresOrg={false} title="Account Security">
      <SecuritySettingsBody />
    </RouteAccessGuard>
  );
}
