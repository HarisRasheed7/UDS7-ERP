'use client';

import Link from 'next/link';
import { useState } from 'react';
import shared from '@platform/shared';
import { StatusBadge, ValidationSummary } from '../../components';
import { AuthLayout } from '../../layouts';
import { authService } from '../../services';
import styles from '../workspace.module.css';

const { registerAccountSchema } = shared;

export default function RegisterPage() {
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorState, setErrorState] = useState(null);
  const [registered, setRegistered] = useState(null);

  async function handleSubmit(event) {
    event.preventDefault();
    setErrorState(null);

    const parsed = registerAccountSchema.safeParse({ fullName, email, password });
    if (!parsed.success) {
      setErrorState({
        message: 'Please resolve the highlighted registration requirements.',
        details: parsed.error.issues.map((i) => ({
          field: i.path.join('.'),
          message: i.message
        }))
      });
      return;
    }

    setSubmitting(true);
    try {
      const result = await authService.registerAccount(parsed.data);
      setRegistered(result);
    } catch (err) {
      setErrorState({
        message: err.message || 'Unable to register account.',
        details: err.details || []
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthLayout
      title="Create Platform Account"
      subtitle="Register an account to provision or join an organization workspace."
    >
      {registered ? (
        <div className={styles.fieldStack}>
          <StatusBadge label="Account Registered" variant="success" showDot />
          <p className={styles.mutedCopy}>
            Account created for <strong>{registered.user?.email}</strong>.{' '}
            {registered.requiresEmailVerification
              ? 'Complete email verification using your verification token before signing in.'
              : 'Your account is active and ready to sign in.'}
          </p>
          <div className={styles.inlineRow}>
            <Link href="/verify-email" className={styles.primaryBtn}>
              Verify Email
            </Link>
            <Link href="/login" className={styles.secondaryBtn}>
              Go to Sign In
            </Link>
          </div>
        </div>
      ) : (
        <form className={styles.fieldStack} onSubmit={handleSubmit} noValidate>
          {errorState ? (
            <ValidationSummary
              title="Registration Validation"
              message={errorState.message}
              details={errorState.details}
            />
          ) : null}

          <div className={styles.fieldGroup}>
            <label htmlFor="reg-fullname" className={styles.label}>
              Full Name
            </label>
            <input
              id="reg-fullname"
              type="text"
              className={styles.input}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Jane Doe"
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="reg-email" className={styles.label}>
              Work Email
            </label>
            <input
              id="reg-email"
              type="email"
              className={styles.input}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="jane@enterprise.com"
              required
            />
          </div>

          <div className={styles.fieldGroup}>
            <label htmlFor="reg-password" className={styles.label}>
              Strong Password
            </label>
            <input
              id="reg-password"
              type="password"
              className={styles.input}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
            <span className={styles.helpText}>
              At least 10 characters, zero spaces, including a letter and a number or symbol.
            </span>
          </div>

          <button type="submit" className={styles.primaryBtn} disabled={submitting}>
            {submitting ? 'Creating Account...' : 'Create Account'}
          </button>
        </form>
      )}

      <div className={styles.authLinksRow}>
        <Link href="/login">Already have an account? Sign In</Link>
      </div>
    </AuthLayout>
  );
}
