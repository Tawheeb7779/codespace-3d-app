import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Mail } from 'lucide-react';
import { AuthLayout, FormMessage } from '@/components/auth/AuthLayout';
import { useDocumentMeta } from '@/components/marketing/Page';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Field';
import { authBackend, authErrorMessage } from '@/stores/authStore';

const BackToSignIn = () => (
  <p className="mt-8 text-center text-base text-ink-muted">
    <Link to="/signin" className="font-medium text-accent hover:underline">
      Back to sign in
    </Link>
  </p>
);

function Unavailable() {
  return (
    <AuthLayout title="Reset your password" lede="This deployment cannot reset passwords.">
      <BackToSignIn />
    </AuthLayout>
  );
}

export function ForgotPasswordPage() {
  useDocumentMeta('Reset your password', 'Get a link to choose a new ElvoCode password.', '/forgot-password');
  const recovery = authBackend()?.recovery;
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  if (!recovery) return <Unavailable />;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await recovery.requestReset(email.trim());
      setSent(true);
    } catch (caught) {
      setError(authErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout title="Reset your password" lede="We will email you a link to choose a new one.">
      <form onSubmit={onSubmit} className="mt-6 space-y-4">
        <Input
          label="Email"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setSent(false);
          }}
          placeholder="you@example.com"
          leading={<Mail className="h-3.5 w-3.5" />}
        />
        {error && <FormMessage tone="error">{error}</FormMessage>}
        {/* The same words whether or not there is an account, so this form
            cannot be used to find out who has one. */}
        {sent && (
          <FormMessage tone="done">
            If an account uses that address, a link is on its way. It works once and expires in an
            hour.
          </FormMessage>
        )}
        <Button type="submit" variant="primary" size="lg" block loading={busy}>
          Email me a link
        </Button>
      </form>
      <BackToSignIn />
    </AuthLayout>
  );
}

export function ResetPasswordPage() {
  useDocumentMeta('Choose a new password', 'Choose a new ElvoCode password.', '/reset-password');
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Held here so it can leave the address bar, and with it the history.
  const [token] = useState(() => params.get('token'));
  const recovery = authBackend()?.recovery;
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  if (!recovery) return <Unavailable />;

  if (!token) {
    return (
      <AuthLayout title="This link cannot be used" lede="It has expired, was already used, or is incomplete.">
        <Button variant="primary" size="lg" block className="mt-6" onClick={() => navigate('/forgot-password')}>
          Get a new link
        </Button>
        <BackToSignIn />
      </AuthLayout>
    );
  }

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await recovery.resetPassword(token, password);
      setDone(true);
      navigate('/reset-password', { replace: true });
    } catch (caught) {
      setError(authErrorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <AuthLayout title="Password changed" lede="You have been signed out everywhere. Sign in with the new one.">
        <Button variant="primary" size="lg" block className="mt-6" onClick={() => navigate('/signin')}>
          Sign in
        </Button>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="Choose a new password" lede="You will be signed out on every device.">
      <form onSubmit={onSubmit} className="mt-6 space-y-4">
        <Input
          label="New password"
          type="password"
          required
          minLength={8}
          autoComplete="new-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          hint="At least 8 characters."
        />
        {error && (
          <FormMessage tone="error">
            {error}{' '}
            <Link to="/forgot-password" className="font-medium text-accent hover:underline">
              Get a new link
            </Link>
          </FormMessage>
        )}
        <Button type="submit" variant="primary" size="lg" block loading={busy}>
          Change password
        </Button>
      </form>
      <BackToSignIn />
    </AuthLayout>
  );
}
