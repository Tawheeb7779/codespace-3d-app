import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AlertCircle, Github, Loader2, Mail } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { Badge } from '@/components/ui/Primitives';
import { authBackend, authErrorMessage, useAuthStore } from '@/stores/authStore';
import { AuthLayout, FormMessage } from '@/components/auth/AuthLayout';
import { cloudConfigDetail, isCloudConfigured } from '@/lib/cloud';
import { rememberReturn, safePath, takeReturn } from '@/lib/auth/returnTo';
import { useDocumentMeta } from '@/components/marketing/Page';

interface AuthPageProps {
  mode: 'signin' | 'signup' | 'callback';
}

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className="h-3.5 w-3.5">
      <path
        fill="currentColor"
        d="M21.35 11.1H12v2.9h5.35c-.23 1.4-1.63 4.1-5.35 4.1-3.22 0-5.85-2.67-5.85-5.95S8.78 6.2 12 6.2c1.83 0 3.06.78 3.76 1.45l2.56-2.47C16.66 3.6 14.53 2.7 12 2.7 6.98 2.7 2.9 6.78 2.9 11.8S6.98 20.9 12 20.9c5.5 0 9.13-3.87 9.13-9.32 0-.62-.07-1.1-.18-1.48Z"
      />
    </svg>
  );
}

/**
 * Title, description and canonical for each mode.
 *
 * Without these, /signin and /signup served the home page's title and its
 * canonical — so two of the three addresses a crawler is actually invited to
 * index declared themselves copies of a third. The callback is a transient
 * landing in the middle of an OAuth round trip and has nothing to index, so
 * it says so.
 */
const META: Record<AuthPageProps['mode'], { title: string; description: string; path: string }> = {
  signin: {
    title: 'Sign in',
    description: 'Sign in to ElvoCode to open your projects in the browser-based editor.',
    path: '/signin',
  },
  signup: {
    title: 'Create an account',
    description:
      'Create an ElvoCode account and start a project in the browser — an editor, a bundler, a shell and a live preview, with nothing to install.',
    path: '/signup',
  },
  callback: {
    title: 'Signing you in',
    description: 'Completing sign-in.',
    path: '/auth/callback',
  },
};

/** Why the provider sent somebody back without a session. */
const REFUSALS: Record<string, string> = {
  access_denied: 'You did not finish signing in with that provider.',
  account_not_linked:
    'An account already uses that email address, and it has not been confirmed. Sign in the way you first did, or confirm the address from the email we sent.',
  email_not_found: 'That provider did not share an email address, which an account needs.',
  state_mismatch: 'That sign-in was started in another window, or took too long. Try again.',
  please_restart_the_process: 'That sign-in was started in another window, or took too long. Try again.',
  INVALID_TOKEN: 'That link has expired or was already used. Sign in to get a new one.',
  TOKEN_EXPIRED: 'That link has expired or was already used. Sign in to get a new one.',
};

/** The provider's code picks one of our sentences. Its own text is never shown. */
function refusal(search: string): string | null {
  const code = new URLSearchParams(search).get('error');
  return code ? (REFUSALS[code] ?? 'The provider refused the sign-in. Try again.') : null;
}

export default function AuthPage({ mode }: AuthPageProps) {
  const meta = META[mode];
  useDocumentMeta(meta.title, meta.description, meta.path);
  const navigate = useNavigate();
  const location = useLocation();
  const { status, error, unconfirmed, busy, signIn, signUp, signInWithOAuth, signInLocally, clearError } =
    useAuthStore();
  const cloud = isCloudConfigured();
  const recovery = authBackend()?.recovery;

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [localBusy, setLocalBusy] = useState(false);
  const [resent, setResent] = useState<{ ok: boolean; text: string } | null>(null);

  const from = safePath((location.state as { from?: string } | null)?.from);
  const redirectTo = from ?? '/dashboard';

  useEffect(() => {
    clearError();
    setResent(null);
  }, [mode, clearError]);

  useEffect(() => {
    if (status !== 'authenticated') return;
    navigate(mode === 'callback' ? takeReturn() : redirectTo, { replace: true });
  }, [status, mode, navigate, redirectTo]);

  if (mode === 'callback') {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 bg-canvas">
        {status !== 'anonymous' ? (
          <>
            <Loader2 className="h-5 w-5 animate-spin text-accent" />
            <p className="text-base text-ink-muted">Completing sign in…</p>
          </>
        ) : (
          <>
            <AlertCircle className="h-5 w-5 text-danger" />
            <p className="text-base text-ink">Sign in did not complete.</p>
            <p className="max-w-sm text-center text-sm text-ink-faint">
              {refusal(location.search) ??
                error ??
                'The provider did not return a session. Try again from the sign-in page.'}
            </p>
            <Link to="/signin">
              <Button size="sm">Back to sign in</Button>
            </Link>
          </>
        )}
      </div>
    );
  }

  const isSignup = mode === 'signup';

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    try {
      if (isSignup) await signUp(email, password, displayName);
      else await signIn(email, password);
    } catch {
      // The store holds the message; the form stays put so it can be shown.
    }
  };

  const onProvider = (provider: 'google' | 'github') => {
    // The provider returns to a fixed address, so the destination waits here.
    rememberReturn(redirectTo);
    void signInWithOAuth(provider).catch(() => undefined);
  };

  const onResend = async () => {
    if (!recovery || !unconfirmed) return;
    setResent(null);
    try {
      await recovery.resendConfirmation(unconfirmed);
      setResent({ ok: true, text: 'Sent. Open the newest email; earlier links may have expired.' });
    } catch (caught) {
      setResent({ ok: false, text: authErrorMessage(caught) });
    }
  };

  const onLocal = async () => {
    setLocalBusy(true);
    try {
      await signInLocally(displayName || 'Local Developer');
    } catch {
      // The store holds the message, and it is rendered below. Letting this
      // reach an onClick handler would only produce an unhandled rejection.
    } finally {
      setLocalBusy(false);
    }
  };

  return (
    <AuthLayout
      title={isSignup ? 'Create your account' : 'Sign in to ElvoCode'}
      lede={
        isSignup
          ? 'Projects, settings and version history follow your account.'
          : 'Pick up where you left off.'
      }
    >
          {!cloud && (
            <div className="mt-5 rounded-lg border border-caution/30 bg-caution/5 p-3">
              <Badge tone="caution">Local Development Mode</Badge>
              <p className="mt-2 text-sm text-ink-muted">
                There is no shared backend here, so email and provider sign-in are unavailable. Continue
                locally and your projects will be stored in this browser only.
              </p>
              {/*
                Name the specific reason. "Not configured" is true for a missing
                variable, a malformed URL and a rejected service-role key alike,
                and an operator staring at a typo needs to know which.
              */}
              <p className="mt-1.5 font-mono text-xs text-ink-faint">{cloudConfigDetail()}</p>
              <Button
                variant="primary"
                size="sm"
                block
                className="mt-3"
                loading={localBusy}
                onClick={onLocal}
              >
                Continue in Local Mode
              </Button>
            </div>
          )}

          <form onSubmit={onSubmit} className="mt-6 space-y-4">
            {isSignup && (
              <Input
                label="Display name"
                autoComplete="name"
                value={displayName}
                onChange={(event) => setDisplayName(event.target.value)}
                placeholder="Ada Lovelace"
                disabled={!cloud}
              />
            )}
            <Input
              label="Email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              leading={<Mail className="h-3.5 w-3.5" />}
              disabled={!cloud}
            />
            <Input
              label="Password"
              type="password"
              required
              minLength={8}
              autoComplete={isSignup ? 'new-password' : 'current-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              hint={isSignup ? 'At least 8 characters.' : undefined}
              disabled={!cloud}
            />

            {!isSignup && recovery && (
              <p className="text-right text-sm">
                <Link to="/forgot-password" className="text-accent hover:underline">
                  Forgot your password?
                </Link>
              </p>
            )}

            {error && (
              <FormMessage tone="error">
                {error}
                {unconfirmed && recovery && (
                  <>
                    {' '}
                    <button
                      type="button"
                      className="font-medium text-accent hover:underline"
                      onClick={() => void onResend()}
                    >
                      Send it again
                    </button>
                  </>
                )}
              </FormMessage>
            )}
            {resent && <FormMessage tone={resent.ok ? 'done' : 'error'}>{resent.text}</FormMessage>}

            <Button
              type="submit"
              variant="primary"
              size="lg"
              block
              loading={busy}
              disabled={!cloud}
            >
              {isSignup ? 'Create account' : 'Sign in'}
            </Button>
          </form>

          <div className="my-6 flex items-center gap-3">
            <span className="h-px flex-1 bg-line" />
            <span className="text-xs uppercase tracking-wider text-ink-faint">or</span>
            <span className="h-px flex-1 bg-line" />
          </div>

          <div className="grid gap-2">
            <Button
              size="lg"
              leading={<GoogleMark />}
              disabled={!cloud || busy}
              onClick={() => onProvider('google')}
            >
              Continue with Google
            </Button>
            <Button
              size="lg"
              leading={<Github className="h-3.5 w-3.5" />}
              disabled={!cloud || busy}
              onClick={() => onProvider('github')}
            >
              Continue with GitHub
            </Button>
          </div>

          {!cloud && (
            <p className="mt-3 text-sm text-ink-faint">
              Provider sign-in needs a shared backend. See the README.
            </p>
          )}

          <p className="mt-8 text-center text-base text-ink-muted">
            {isSignup ? 'Already have an account?' : 'New to ElvoCode?'}{' '}
            <Link
              to={isSignup ? '/signin' : '/signup'}
              state={from ? { from } : undefined}
              className="font-medium text-accent hover:underline"
            >
              {isSignup ? 'Sign in' : 'Create one'}
            </Link>
          </p>
    </AuthLayout>
  );
}
