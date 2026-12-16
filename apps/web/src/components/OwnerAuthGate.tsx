import { useState, type FormEvent } from 'react';
import { Lock, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useAppState } from '../state/AppStateContext.js';

export function OwnerAuthGate() {
  const { authSession, authSubmitting, authError, isOffline, signInOwner } = useAppState();
  const [passphrase, setPassphrase] = useState('');

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = passphrase.trim();
    if (!trimmed) {
      return;
    }
    const ok = await signInOwner(trimmed);
    if (ok) {
      setPassphrase('');
    }
  };

  const bindingAddress = authSession?.bindingAddress ?? '127.0.0.1:8787';
  const tlsProtected = Boolean(authSession?.trustProxyTls && !authSession?.allowInsecureLanHttp);

  return (
    <section
      className="flex flex-1 items-center justify-center overflow-y-auto bg-bg-base p-4 md:p-8"
      aria-labelledby="owner-auth-heading"
      data-testid="owner-auth-gate"
    >
      <div className="w-full max-w-md rounded-[14px] border border-border-strong bg-bg-surface p-6 shadow-xl">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[10px] border border-border-strong bg-bg-elevated text-accent">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 id="owner-auth-heading" className="text-lg font-semibold text-text-primary">
              Owner Sign In Required
            </h1>
            <p className="text-xs text-text-secondary">
              Remote / VPS session authentication via HttpOnly cookie
            </p>
          </div>
        </div>

        <div className="mt-4 flex flex-wrap gap-2 text-[11px]">
          <span className="inline-flex items-center gap-1 rounded border border-border-strong bg-bg-elevated px-2.5 py-1 font-semibold text-text-primary">
            <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
            <span>{tlsProtected ? 'TLS Reverse Proxy' : 'LAN / Local Mode'}</span>
          </span>
          <span className="tabular-nums rounded border border-border-subtle bg-bg-elevated px-2.5 py-1 font-medium text-text-secondary">
            {bindingAddress}
          </span>
        </div>

        {authSession?.allowInsecureLanHttp && (
          <div
            role="status"
            className="warn-striped-subtle mt-3 rounded-[8px] border border-warn p-2.5 text-xs"
          >
            <strong>Insecure LAN HTTP active:</strong> live execution remains hard-blocked until TLS
            proxy termination is enabled.
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
          <div>
            <label
              htmlFor="owner-passphrase-input"
              className="block text-xs font-medium text-text-secondary"
            >
              Owner Passphrase or PIN
            </label>
            <input
              id="owner-passphrase-input"
              type="password"
              value={passphrase}
              onChange={(e) => setPassphrase(e.target.value)}
              autoComplete="current-password"
              placeholder="Enter owner passphrase or PIN"
              disabled={authSubmitting || isOffline}
              className="mt-1.5 min-h-[44px] w-full rounded-[8px] border border-border-strong bg-bg-base px-3 py-2 text-sm text-text-primary placeholder:text-text-muted disabled:opacity-50"
              data-testid="owner-passphrase-input"
            />
          </div>

          {authError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-[8px] border border-danger bg-bg-elevated px-3 py-2 text-xs font-medium text-bear-text"
              data-testid="owner-auth-error"
            >
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{authError}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={authSubmitting || isOffline || passphrase.trim().length === 0}
            className="inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-[8px] bg-accent-strong px-4 py-2 text-sm font-semibold text-accent-on-fill hover:opacity-90 disabled:opacity-50"
            data-testid="owner-sign-in-btn"
          >
            <Lock className="h-4 w-4" aria-hidden="true" />
            <span>{authSubmitting ? 'Signing In…' : 'Sign In'}</span>
          </button>
        </form>

        <p className="mt-4 text-[11px] leading-relaxed text-text-secondary">
          Session credentials are verified server-side via scrypt and stored exclusively in an{' '}
          <code className="font-mono text-text-primary">HttpOnly; SameSite=Strict</code> cookie —
          never in browser storage.
        </p>
      </div>
    </section>
  );
}
