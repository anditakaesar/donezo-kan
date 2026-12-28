import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { ArrowRight, CheckCircle2, KeyRound, ShieldCheck } from 'lucide-react';
import { ApiError, defaultApiClient } from '../../api/client';
import type { User } from '../../types/auth';
import { navigate } from '../../ui/router';
import { BrandLogo } from '../ui/Primitives';

function AuthBackdrop({ children }: { children: ReactNode }) {
  return (
    <div className="relative min-h-screen w-full overflow-hidden bg-[#0E2825] flex flex-col items-center justify-center p-4">
      {/* Subtle blocky Kanban columns silhouette */}
      <div
        className="pointer-events-none absolute inset-0 flex items-center justify-center gap-6 opacity-20 px-8"
        aria-hidden="true"
      >
        <div className="hidden lg:flex flex-col gap-3 w-56 h-[560px] bg-white/10 border border-white/10 p-4 mt-4">
          <div className="h-20 bg-white/15" />
          <div className="h-28 bg-white/15" />
          <div className="h-16 bg-white/15" />
        </div>
        <div className="hidden md:flex flex-col gap-3 w-56 h-[480px] bg-white/10 border border-white/10 p-4 mt-14">
          <div className="h-24 bg-white/15" />
          <div className="h-20 bg-white/15" />
        </div>
        <div className="hidden md:flex flex-col gap-3 w-56 h-[520px] bg-white/10 border border-white/10 p-4 -mt-8">
          <div className="h-24 bg-white/15" />
          <div className="h-28 bg-white/15" />
        </div>
        <div className="hidden lg:flex flex-col gap-3 w-56 h-[440px] bg-white/10 border border-white/10 p-4 mt-16">
          <div className="h-20 bg-white/15" />
        </div>
      </div>

      <div className="relative z-10 w-full max-w-[420px]">
        <div className="bg-surface-modal text-text-primary shadow-block-lg border border-border-light px-7 py-8">
          {children}
        </div>
        <p className="mt-5 text-center text-xs text-slate-400">
          Donezo Kanban · Self-hosted &amp; Offline-First
        </p>
      </div>
    </div>
  );
}

function PasswordInput({
  id,
  label,
  value,
  onChange,
  placeholder,
  autoComplete,
  minLength,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  autoComplete?: string;
  minLength?: number;
}) {
  return (
    <div>
      <label htmlFor={id} className="block text-xs font-medium text-text-secondary mb-1.5">
        {label}
      </label>
      <input
        id={id}
        type="password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        minLength={minLength}
        required
        className="w-full h-10 border border-border-light bg-white px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
      />
    </div>
  );
}

export function FirstRunSetupPage({ onAuthenticated }: { onAuthenticated: (user: User) => void }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 12) {
      setError('Password must be at least 12 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const { user } = await defaultApiClient.setupAdmin({ email, name, password });
      onAuthenticated(user);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Failed to initialize administrator account.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthBackdrop>
      <div className="flex flex-col items-center text-center mb-6">
        <BrandLogo size="lg" showWordmark={false} />
        <span className="mt-2.5 inline-flex items-center gap-1 bg-teal-50 border border-teal-200 px-2.5 py-0.5 text-[11px] font-semibold text-teal-800">
          <ShieldCheck className="h-3 w-3" /> First-Run Setup
        </span>
        <h1 className="mt-2.5 text-2xl font-bold text-text-primary">Create admin account</h1>
        <p className="mt-1 text-xs text-text-secondary">
          Initialize this Donezo instance with its first administrator account.
        </p>
      </div>

      {error && (
        <div className="mb-4 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label htmlFor="setup-name" className="block text-xs font-medium text-text-secondary mb-1.5">
            Full Name
          </label>
          <input
            id="setup-name"
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Andita Fahmi"
            autoComplete="name"
            required
            className="w-full h-10 border border-border-light bg-white px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
          />
        </div>

        <div>
          <label htmlFor="setup-email" className="block text-xs font-medium text-text-secondary mb-1.5">
            Email
          </label>
          <input
            id="setup-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="admin@example.com"
            autoComplete="email"
            required
            className="w-full h-10 border border-border-light bg-white px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
          />
        </div>

        <PasswordInput
          id="setup-password"
          label="Password (min 12 characters)"
          value={password}
          onChange={setPassword}
          placeholder="••••••••••••"
          autoComplete="new-password"
          minLength={12}
        />

        <PasswordInput
          id="setup-confirm"
          label="Confirm Password"
          value={confirmPassword}
          onChange={setConfirmPassword}
          placeholder="••••••••••••"
          autoComplete="new-password"
          minLength={12}
        />

        <button
          type="submit"
          disabled={submitting}
          className="mt-2 w-full h-10 inline-flex items-center justify-center gap-2 bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 transition-colors cursor-pointer shadow-block-sm"
        >
          {submitting ? 'Initializing...' : 'Initialize workspace'}
          <ArrowRight className="h-4 w-4" />
        </button>
      </form>
    </AuthBackdrop>
  );
}

export function LoginPage({
  allowOpenSignup,
  onAuthenticated,
}: {
  allowOpenSignup: boolean;
  onAuthenticated: (user: User) => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const { user } = await defaultApiClient.login({ email, password });
      onAuthenticated(user);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to sign in. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthBackdrop>
      <div className="flex flex-col items-center text-center mb-6">
        <BrandLogo size="lg" showWordmark={false} />
        <span className="mt-2 text-sm font-bold text-text-primary">Donezo</span>
        <h1 className="mt-1.5 text-2xl font-bold text-text-primary">Sign in to Donezo</h1>
        <p className="mt-1 text-xs text-text-secondary">
          Enter your email and password to access your workspaces.
        </p>
      </div>

      {error && (
        <div className="mb-4 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {error}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <div>
          <label htmlFor="login-email" className="block text-xs font-medium text-text-secondary mb-1.5">
            Email
          </label>
          <input
            id="login-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            autoComplete="email"
            required
            className="w-full h-10 border border-border-light bg-white px-3 text-sm text-text-primary placeholder:text-text-muted focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
          />
        </div>

        <PasswordInput
          id="login-password"
          label="Password"
          value={password}
          onChange={setPassword}
          placeholder="••••••••••••"
          autoComplete="current-password"
        />

        <button
          type="submit"
          disabled={submitting}
          className="w-full h-10 inline-flex items-center justify-center gap-2 bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 transition-colors cursor-pointer shadow-block-sm"
        >
          {submitting ? 'Signing in...' : 'Sign in'}
          <ArrowRight className="h-4 w-4" />
        </button>
      </form>

      <div className="mt-5 text-center text-xs text-text-secondary">
        {allowOpenSignup ? (
          <span>
            New here?{' '}
            <button
              type="button"
              onClick={() => navigate('/register')}
              className="font-medium text-brand-primary hover:underline cursor-pointer"
            >
              Create an account
            </button>
          </span>
        ) : (
          <span>Need an account or password reset? Contact your workspace admin.</span>
        )}
      </div>
    </AuthBackdrop>
  );
}

export function RegisterPage({
  token,
  allowOpenSignup,
  onAuthenticated,
}: {
  token: string;
  allowOpenSignup: boolean;
  onAuthenticated: (user: User) => void;
}) {
  const [activeToken, setActiveToken] = useState(() => token.trim());
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Latch single-use token into state and immediately strip ?token=... from browser URL bar.
  useEffect(() => {
    const trimmed = token.trim();
    if (trimmed) {
      setActiveToken(trimmed);
    }
    if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [token]);

  const hasInvite = activeToken.length > 0;
  const blocked = !hasInvite && !allowOpenSignup;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 12) {
      setError('Password must be at least 12 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const { user } = await defaultApiClient.register({
        token: hasInvite ? activeToken : undefined,
        email,
        name,
        password,
      });
      onAuthenticated(user);
      navigate('/', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Registration failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthBackdrop>
      <div className="flex flex-col items-center text-center mb-6">
        <BrandLogo size="lg" showWordmark={false} />
        <h1 className="mt-3 text-2xl font-bold text-text-primary">
          {hasInvite ? 'Accept your invite' : 'Create your account'}
        </h1>
        <p className="mt-1 text-xs text-text-secondary">
          {hasInvite
            ? 'Enter the invited email address and choose a strong password.'
            : 'Register an email and password to join Donezo.'}
        </p>
      </div>

      {blocked ? (
        <div className="border border-amber-200 bg-amber-50 p-4 text-center text-xs text-amber-900">
          <p className="font-semibold">Invite link required</p>
          <p className="mt-1">
            Open signup is disabled on this instance. Ask your workspace admin for a single-use
            invite link.
          </p>
          <button
            type="button"
            onClick={() => navigate('/login')}
            className="mt-3 h-9 inline-flex items-center justify-center gap-1 bg-brand-primary border border-brand-primary-hover px-4 text-xs font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-xs"
          >
            Back to Sign in
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="mb-4 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <div>
              <label htmlFor="reg-name" className="block text-xs font-medium text-text-secondary mb-1.5">
                Full Name
              </label>
              <input
                id="reg-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Maya Pratama"
                autoComplete="name"
                required
                className="w-full h-10 border border-border-light bg-white px-3 text-sm text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
              />
            </div>

            <div>
              <label htmlFor="reg-email" className="block text-xs font-medium text-text-secondary mb-1.5">
                {hasInvite ? 'Invited Email' : 'Email'}
              </label>
              <input
                id="reg-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="teammate@company.com"
                autoComplete="email"
                required
                className="w-full h-10 border border-border-light bg-white px-3 text-sm text-text-primary focus:border-brand-action focus:outline-none focus:ring-2 focus:ring-brand-action/20 shadow-block-xs"
              />
            </div>

            <PasswordInput
              id="reg-password"
              label="Password (min 12 characters)"
              value={password}
              onChange={setPassword}
              placeholder="••••••••••••"
              autoComplete="new-password"
              minLength={12}
            />

            <PasswordInput
              id="reg-confirm"
              label="Confirm Password"
              value={confirmPassword}
              onChange={setConfirmPassword}
              placeholder="••••••••••••"
              autoComplete="new-password"
              minLength={12}
            />

            <button
              type="submit"
              disabled={submitting}
              className="mt-2 w-full h-10 inline-flex items-center justify-center gap-2 bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 transition-colors cursor-pointer shadow-block-sm"
            >
              {submitting ? 'Creating account...' : 'Create account'}
              <ArrowRight className="h-4 w-4" />
            </button>
          </form>

          <p className="mt-5 text-center text-xs text-text-secondary">
            Already have an account?{' '}
            <button
              type="button"
              onClick={() => navigate('/login')}
              className="font-medium text-brand-primary hover:underline cursor-pointer"
            >
              Sign in
            </button>
          </p>
        </>
      )}
    </AuthBackdrop>
  );
}

export function PasswordResetPage({ token }: { token: string }) {
  const [activeToken, setActiveToken] = useState(() => token.trim());
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Latch single-use reset token into state and strip ?token=... from the browser URL bar.
  useEffect(() => {
    const trimmed = token.trim();
    if (trimmed) {
      setActiveToken(trimmed);
    }
    if (typeof window !== 'undefined' && window.location.search.includes('token=')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, [token]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!activeToken) {
      setError('Missing password reset token.');
      return;
    }
    if (newPassword.length < 12) {
      setError('Password must be at least 12 characters long.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      await defaultApiClient.confirmPasswordReset({ token: activeToken, newPassword });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Password reset failed.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthBackdrop>
      <div className="flex flex-col items-center text-center mb-6">
        <div className="h-11 w-11 bg-teal-50 border border-teal-200 text-brand-primary flex items-center justify-center shadow-block-xs">
          <KeyRound className="h-5 w-5" />
        </div>
        <h1 className="mt-3 text-2xl font-bold text-text-primary">Set a new password</h1>
        <p className="mt-1 text-xs text-text-secondary">
          All existing sessions will be revoked when your password changes.
        </p>
      </div>

      {done ? (
        <div className="border border-emerald-200 bg-emerald-50 p-4 text-center">
          <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
          <p className="mt-2 text-sm font-semibold text-emerald-900">Password updated</p>
          <p className="mt-1 text-xs text-emerald-800">
            You can now sign in with your new password.
          </p>
          <button
            type="button"
            onClick={() => navigate('/login', { replace: true })}
            className="mt-4 w-full h-10 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover cursor-pointer shadow-block-sm"
          >
            Continue to Sign in
          </button>
        </div>
      ) : (
        <>
          {error && (
            <div className="mb-4 border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            <PasswordInput
              id="reset-new-password"
              label="New Password (min 12 characters)"
              value={newPassword}
              onChange={setNewPassword}
              placeholder="••••••••••••"
              autoComplete="new-password"
              minLength={12}
            />
            <PasswordInput
              id="reset-confirm-password"
              label="Confirm New Password"
              value={confirmPassword}
              onChange={setConfirmPassword}
              placeholder="••••••••••••"
              autoComplete="new-password"
              minLength={12}
            />
            <button
              type="submit"
              disabled={submitting || !activeToken}
              className="mt-2 w-full h-10 inline-flex items-center justify-center bg-brand-primary border border-brand-primary-hover px-4 text-sm font-medium text-white hover:bg-brand-primary-hover disabled:opacity-60 transition-colors cursor-pointer shadow-block-sm"
            >
              {submitting ? 'Updating password...' : 'Update password'}
            </button>
          </form>
        </>
      )}
    </AuthBackdrop>
  );
}
