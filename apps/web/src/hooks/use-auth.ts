import { useCallback, useEffect, useState } from 'react';
import type { RecordModel } from 'pocketbase';

export type AuthUser = { id: string; email: string; name: string; role: string };
type AuthResponse = {
  ok?: boolean; authenticated?: boolean; user?: AuthUser; csrfToken?: string;
  challengeId?: string; channel?: 'email' | 'sms'; totpRequired?: boolean;
  recoveryCodes?: string[]; error?: string; csv?: string; items?: RecordModel[]; item?: RecordModel; page?: number; perPage?: number; totalItems?: number; totalPages?: number;
};

let csrfToken = '';

export const authRequest = async (body: Record<string, unknown>, endpoint = '/api/auth'): Promise<AuthResponse> => {
  const response = await fetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers: {
      'Content-Type': 'application/json',
      ...(csrfToken ? { 'X-CSRF-Token': csrfToken } : {}),
    },
    body: JSON.stringify(body),
  });
  const result = await response.json().catch(() => ({})) as AuthResponse;
  if (!response.ok) throw new Error(result.error || 'Authentication request failed.');
  if (result.csrfToken) csrfToken = result.csrfToken;
  return result;
};

/** Browser state mirrors the server session; no PocketBase token or session secret is persisted. */
export function useAuth() {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const result = await authRequest({ mode: 'session' });
      setUser(result.authenticated && result.user ? result.user : null);
    } catch {
      setUser(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const login = useCallback(async (email: string, password: string, channel: 'email' | 'sms') => {
    return authRequest({ mode: 'login', email, password, channel });
  }, []);

  const verifyPin = useCallback(async (challengeId: string, pin: string) => {
    const result = await authRequest({ mode: 'verify-pin', challengeId, pin });
    if (result.user) setUser(result.user);
    return result;
  }, []);

  const verifyTotp = useCallback(async (challengeId: string, totpCode?: string, recoveryCode?: string) => {
    const result = await authRequest({ mode: 'verify-totp', challengeId, totpCode, recoveryCode });
    if (result.user) setUser(result.user);
    return result;
  }, []);

  const startPhoneVerification = useCallback(async (phone: string) => authRequest({ mode: 'phone-start', phone }), []);

  const confirmPhoneVerification = useCallback(async (challengeId: string, pin: string) => authRequest({ mode: 'phone-confirm', challengeId, pin }), []);

  const logout = useCallback(async () => {
    try { await authRequest({ mode: 'logout' }); }
    finally { csrfToken = ''; setUser(null); }
  }, []);

  return { user, isAuthed: Boolean(user), isLoading, refresh, login, verifyPin, verifyTotp, startPhoneVerification, confirmPhoneVerification, logout };
}

export default useAuth;
