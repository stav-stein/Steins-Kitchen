import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { useAuthStore } from '../store/useAuthStore';

export function LoginPage() {
  const { t } = useTranslation();
  const login = useAuthStore(s => s.login);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await login(password);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'wrong_password') setError(t('auth.wrong'));
      else if (err instanceof ApiError && err.code) setError(err.message);
      else setError(t('auth.failed'));
      setBusy(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center bg-background px-6">
      <form onSubmit={handleSubmit} className="flex w-full max-w-sm flex-col gap-4">
        <h1 className="font-headline text-3xl italic text-primary">{t('app.name')}</h1>
        <p className="text-on-surface-variant">{t('auth.intro')}</p>
        <label htmlFor="password" className="text-sm font-medium text-on-surface">
          {t('auth.password')}
        </label>
        <input
          id="password"
          type="password"
          autoComplete="current-password"
          autoFocus
          required
          value={password}
          onChange={e => setPassword(e.target.value)}
          aria-describedby={error ? 'login-error' : undefined}
          className="w-full rounded-full border border-outline-variant bg-surface-container px-5 py-3.5
            font-body text-base text-on-surface focus:border-transparent focus:outline-none focus:ring-2 focus:ring-primary"
        />
        {error && (
          <p id="login-error" role="alert" className="text-sm text-error">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="rounded-full bg-primary px-5 py-3.5 font-label text-sm font-bold text-on-primary
            hover:opacity-90 disabled:opacity-60"
        >
          {t('auth.submit')}
        </button>
      </form>
    </main>
  );
}
