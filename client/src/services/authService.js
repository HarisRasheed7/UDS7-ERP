import { apiRequest, clearSessionCsrfToken, setSessionCsrfToken } from './apiClient';

export async function registerAccount(payload) {
  const res = await apiRequest('/auth/register', {
    method: 'POST',
    body: payload
  });
  return res.data;
}

export async function verifyEmail(token) {
  const res = await apiRequest('/auth/verify-email', {
    method: 'POST',
    body: { token }
  });
  return res.data;
}

export async function acceptInvitation(payload) {
  const res = await apiRequest('/auth/accept-invite', {
    method: 'POST',
    body: payload
  });
  return res.data;
}

export async function login(credentials) {
  const res = await apiRequest('/auth/login', {
    method: 'POST',
    body: credentials
  });
  if (res.data?.csrfToken) {
    setSessionCsrfToken(res.data.csrfToken);
  }
  return res.data;
}

export async function completeMfaChallenge({ mfaToken, code }) {
  const res = await apiRequest('/auth/mfa/challenge', {
    method: 'POST',
    body: { mfaToken, code }
  });
  if (res.data?.csrfToken) {
    setSessionCsrfToken(res.data.csrfToken);
  }
  return res.data;
}

export async function getCurrentUser() {
  const res = await apiRequest('/auth/me', {
    method: 'GET'
  });
  return res.data;
}

export async function logoutSession() {
  try {
    const res = await apiRequest('/auth/logout', {
      method: 'POST',
      body: {}
    });
    return res.data;
  } finally {
    clearSessionCsrfToken();
  }
}

export async function listActiveSessions() {
  const res = await apiRequest('/auth/sessions', { method: 'GET' });
  return res.data?.sessions || [];
}

export async function revokeSessionById(sessionId) {
  const res = await apiRequest(`/auth/sessions/${sessionId}`, {
    method: 'DELETE'
  });
  return res.data;
}

export async function requestPasswordReset(email) {
  const res = await apiRequest('/auth/password/forgot', {
    method: 'POST',
    body: { email }
  });
  return res.data;
}

export async function confirmPasswordReset({ token, newPassword }) {
  const res = await apiRequest('/auth/password/reset', {
    method: 'POST',
    body: { token, newPassword }
  });
  clearSessionCsrfToken();
  return res.data;
}

export async function changePassword({ currentPassword, newPassword }) {
  const res = await apiRequest('/auth/password/change', {
    method: 'POST',
    body: { currentPassword, newPassword }
  });
  if (res.data?.csrfToken) {
    setSessionCsrfToken(res.data.csrfToken);
  }
  return res.data;
}

export async function beginMfaSetup() {
  const res = await apiRequest('/auth/mfa/setup', {
    method: 'POST',
    body: {}
  });
  return res.data;
}

export async function enableMfa(code) {
  const res = await apiRequest('/auth/mfa/enable', {
    method: 'POST',
    body: { code }
  });
  return res.data;
}

export async function disableMfa({ currentPassword, code }) {
  const res = await apiRequest('/auth/mfa/disable', {
    method: 'POST',
    body: { currentPassword, code }
  });
  return res.data;
}
