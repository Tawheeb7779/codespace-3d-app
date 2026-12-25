import type { AuthUser } from '@/types';

/** What the application needs from whoever holds its accounts. */
export interface AuthBackend {
  /** The person signed in, or null. Throws when it could not be found out. */
  restore(): Promise<AuthUser | null>;
  /** Call back whenever the person signed in may have changed. */
  watch(changed: (user: AuthUser | null) => void): void;
  /** Null means the address has to be confirmed first. */
  signUp(email: string, password: string, displayName: string): Promise<AuthUser | null>;
  signIn(email: string, password: string): Promise<AuthUser>;
  /** Leaves the page. The provider sends the browser back to `/auth/callback`. */
  startOAuth(provider: 'google' | 'github'): Promise<void>;
  signOut(): Promise<void>;
  /** Absent where the deployment has no way to do it. */
  recovery?: {
    resendConfirmation(email: string): Promise<void>;
    requestReset(email: string): Promise<void>;
    resetPassword(token: string, password: string): Promise<void>;
  };
}
