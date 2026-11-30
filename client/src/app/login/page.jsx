'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import shared from '@platform/shared';
import { ValidationSummary } from '../../components';
import { useAuth } from '../../hooks/useAuth';
import { useNotifications } from '../../hooks/useNotifications';
import { AuthLayout } from '../../layouts';
import styles from '../workspace.module.css';

const { loginSchema, mfaChallengeSchema } = shared;

export default function LoginPage() {
  const router = useRouter();
  const { login, completeMfa } = useAuth();
  const { success } = useNotifications();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mfaChallenge, setMfaChallenge] = useState(null);
  const [mfaCode, setMfaCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorState, setErrorState] = useState(null);

  async function handleCredentialsSubmit(event) {
    event.preventDefault();
    setErrorState(null);

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      setErrorState({
        message: 'Check your login credentials.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setSubmitting(true);
    try {
      const result = await login(parsed.data);
      if (result.mfaRequired) {
        setMfaChallenge({ mfaToken: result.mfaToken, expiresAt: result.expiresAt });
        return;
      }
      success('Signed in', 'Session cookies verified and workspace initializing.');
      router.push('/');
    } catch (err) {
      setErrorState({
        message: err.message || 'Sign in failed.',
        details: err.details || []
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleMfaSubmit(event) {
    event.preventDefault();
    setErrorState(null);

    const parsed = mfaChallengeSchema.safeParse({
      mfaToken: mfaChallenge?.mfaToken || '',
      code: mfaCode
    });
    if (!parsed.success) {
      setErrorState({
        message: 'Enter a valid 6-digit TOTP authenticator or recovery code.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setSubmitting(true);
    try {
      await completeMfa(parsed.data);
      success('MFA verified', 'Authenticated session established.');
      router.push('/');
    } catch (err) {
      setErrorState({
        message: err.message || 'MFA verification failed.',
        details: err.details || []
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title={mfaChallenge ? 'Two-Factor Verification' : 'Sign In'}
      subtitle={
        mfaChallenge
          ? 'Enter your 6-digit TOTP authenticator code or recovery code to complete login.'
          : 'Authenticate with your enterprise workspace credentials.'
      }
    >
      {errorState ? (
        <ValidationSummary
          title="Authentication Notice"
          message={errorState.message}
          details={errorState.details}
        />
      ) : null}

      {mfaChallenge ? (
        <form className={styles.fieldStack} onSubmit={handleMfaSubmit} noValidate>
          <div className={styles.fieldGroup}>
            <label htmlFor="mfa-code" className={styles.label}>
              Authenticator or Recovery Code
            </label>
            <input
              id="mfa-code"
              type="text"
              className={styles.input}
              value={mfaCode}
              onChange={(e) => setMfaCode(e.target.value)}
              placeholder="123456"
              autoComplete="one-time-code"
              required
            />
          </div>

          <button type="submit" className={styles.primaryBtn} disabled={submitting}>
            {submitting ? 'Verifying Code...' : 'Complete Sign In'}
          </button>

          <button
            type="button"
            className={styles.secondaryBtn}
            onClick={() => {
              setMfaChallenge(null);
              setMfaCode('');
              setErrorState(null);
            }}
          >
            Back to Password Login
          </button>
        </form>
      ) : (
        <form className={styles.fieldStack} onSubmit={handleCredentialsSubmit} noValidate>
          <div className={styles.fieldGroup}>
            <label htmlFor="login-email" className={styles.label}>
              Work Email
            </label>
            <input
              id="login-email"
              type="email"
              className={styles.input}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="user@company.com"
              autoComplete="email"
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="login-password" className={styles.label}>
              Password
            </label>
            <input
              id="login-password"
              type="password"
              className={styles.input}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
            />
          </div>

          <button type="submit" className={styles.primaryBtn} disabled={submitting}>
            {submitting ? 'Signing In...' : 'Sign In'}
          </button>
        </form>
      )}

      <div className={styles.authLinksRow}>
        <Link href="/register">Create account</Link>
        <Link href="/forgot-password">Forgot password?</Link>
        <Link href="/verify-email">Verify email</Link>
      </div>
    </AuthLayout>
  );
}
