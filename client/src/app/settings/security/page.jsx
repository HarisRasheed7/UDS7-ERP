'use client';

import { useCallback, useEffect, useState } from 'react';
import shared from '@platform/shared';
import {
  Button,
  ConfirmationDialog,
  DataTable,
  FormField,
  RouteAccessGuard,
  StatusBadge,
  TextInput,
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
  const [sessionToRevoke, setSessionToRevoke] = useState(null);
  const [revoking, setRevoking] = useState(false);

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

  async function confirmRevokeSession() {
    if (!sessionToRevoke) return;
    setRevoking(true);
    try {
      await authService.revokeSessionById(sessionToRevoke.id);
      success('Session revoked', 'Token family and session cookie invalidated.');
      setSessionToRevoke(null);
      await loadSessions();
    } catch (err) {
      notifyError('Unable to revoke session', err.message);
    } finally {
      setRevoking(false);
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
        <div className={styles.fieldStack}>
          <h2 className={styles.sectionHeading}>Authenticated Sessions ({sessions.length})</h2>
          <DataTable
            caption="Active authenticated user sessions"
            loading={loadingSessions}
            error={sessionsError}
            onRetry={loadSessions}
            rows={sessions}
            enableColumnToggle={false}
            columns={[
              {
                key: 'id',
                label: 'Session ID',
                render: (sess) => (
                  <span className={styles.mono}>
                    {sess.id.slice(0, 8)}{' '}
                    {sess.isCurrent ? <StatusBadge label="Current" variant="info" /> : null}
                  </span>
                )
              },
              {
                key: 'ipAddress',
                label: 'IP / Client',
                render: (sess) => sess.ipAddress || 'Local / API'
              },
              {
                key: 'expiresAt',
                label: 'Expires',
                sortable: true,
                render: (sess) => (
                  <span className={styles.mono}>
                    {sess.expiresAt ? new Date(sess.expiresAt).toLocaleString() : '—'}
                  </span>
                )
              },
              {
                key: 'action',
                label: 'Action',
                render: (sess) => (
                  <Button variant="danger" size="sm" onClick={() => setSessionToRevoke(sess)}>
                    Revoke
                  </Button>
                )
              }
            ]}
          />
        </div>
      ) : null}

      {activeSection === 'password' ? (
        <form className={styles.fieldStack} onSubmit={handleChangePassword} noValidate>
          <h2 className={styles.sectionHeading}>Change Password</h2>
          {passwordError ? (
            <ValidationSummary message={passwordError.message} details={passwordError.details} />
          ) : null}

          <FormField id="sec-current-pw" label="Current Password" required>
            <TextInput
              type="password"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              required
            />
          </FormField>

          <FormField id="sec-new-pw" label="New Strong Password" required>
            <TextInput
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              required
            />
          </FormField>

          <div>
            <Button type="submit" variant="primary" loading={changingPassword}>
              {changingPassword ? 'Updating...' : 'Update Password & Revoke Other Sessions'}
            </Button>
          </div>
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

              <FormField id="mfa-disable-pw" label="Current Password" required>
                <TextInput
                  type="password"
                  value={mfaDisablePassword}
                  onChange={(e) => setMfaDisablePassword(e.target.value)}
                  required
                />
              </FormField>

              <FormField id="mfa-disable-code" label="6-Digit TOTP / Recovery Code" required>
                <TextInput value={mfaCode} onChange={(e) => setMfaCode(e.target.value)} required />
              </FormField>

              <div>
                <Button type="submit" variant="dangerSolid" loading={mfaWorking}>
                  {mfaWorking ? 'Disabling...' : 'Disable MFA'}
                </Button>
              </div>
            </form>
          ) : mfaSetupData ? (
            <form className={styles.fieldStack} onSubmit={handleEnableMfa} noValidate>
              <p className={styles.mutedCopy}>
                Add the secret below to your authenticator app, then verify with a generated code:
              </p>
              <code className={styles.codePill}>Secret: {mfaSetupData.secret}</code>

              <FormField id="mfa-enable-code" label="Verification Code" required>
                <TextInput
                  value={mfaCode}
                  onChange={(e) => setMfaCode(e.target.value)}
                  placeholder="123456"
                  required
                />
              </FormField>

              <div>
                <Button type="submit" variant="primary" loading={mfaWorking}>
                  {mfaWorking ? 'Verifying...' : 'Enable MFA'}
                </Button>
              </div>
            </form>
          ) : (
            <div>
              <p className={styles.mutedCopy} style={{ marginBottom: '12px' }}>
                Protect privileged financial and tenant operations with an authenticator app.
              </p>
              <Button variant="primary" onClick={handleBeginMfa} loading={mfaWorking}>
                {mfaWorking ? 'Preparing Setup...' : 'Begin TOTP Setup'}
              </Button>
            </div>
          )}
        </div>
      ) : null}

      <ConfirmationDialog
        isOpen={Boolean(sessionToRevoke)}
        onClose={() => setSessionToRevoke(null)}
        onConfirm={confirmRevokeSession}
        confirming={revoking}
        destructive
        title="Revoke Authenticated Session"
        message="Confirm revoking this session token immediately?"
        consequence={
          sessionToRevoke?.isCurrent
            ? 'Revoking your current session will immediately sign you out of this browser.'
            : 'The target device or session will lose API access and require re-authentication.'
        }
        confirmLabel="Revoke Session"
      />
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
