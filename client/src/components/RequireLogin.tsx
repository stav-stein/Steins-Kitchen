import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../store/useAuthStore';
import { LoginPage } from '../pages/LoginPage';
import { Spinner } from './ui/Spinner';

/** Shows the login form in place of the page, so the address (e.g. /add?url=…) is kept. */
export function RequireLogin({ children }: { children: React.ReactNode }) {
  const { t } = useTranslation();
  const { signedIn, checkFailed, check } = useAuthStore();

  useEffect(() => {
    if (signedIn === null) void check();
  }, [signedIn, check]);

  if (signedIn) return <>{children}</>;
  if (signedIn === false) return <LoginPage />;

  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-background">
      {checkFailed ? (
        <>
          <p className="text-on-surface-variant">{t('auth.offline')}</p>
          <button type="button" onClick={() => void check()} className="font-medium text-primary hover:opacity-70">
            {t('auth.retry')}
          </button>
        </>
      ) : (
        <Spinner />
      )}
    </div>
  );
}
