import { AlertTriangle, Info, ShieldAlert, X } from 'lucide-react';
import { useAppState } from '../state/AppStateContext.js';

export function ToastContainer() {
  const { toasts, dismissToast } = useAppState();

  if (toasts.length === 0) {
    return null;
  }

  return (
    <div
      className="pointer-events-none fixed top-12 right-3 left-3 z-50 flex flex-col gap-2 md:top-11 md:left-auto md:w-96"
      data-testid="toast-container"
    >
      {toasts.map((toast) => {
        const isCritical = toast.severity === 'critical';
        const isWarn = toast.severity === 'warn';
        return (
          <div
            key={toast.id}
            role={isCritical ? 'alert' : 'status'}
            aria-live={isCritical ? 'assertive' : 'polite'}
            className={`pointer-events-auto flex items-center justify-between gap-2 rounded-[8px] border px-3 py-2 text-xs font-medium shadow-lg ${
              isCritical
                ? 'border-danger bg-danger text-danger-on-fill'
                : isWarn
                  ? 'warn-striped-subtle border-warn'
                  : 'border-border-strong bg-bg-elevated text-text-primary'
            }`}
          >
            <div className="flex items-center gap-2">
              {isCritical ? (
                <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : isWarn ? (
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <Info className="h-4 w-4 shrink-0 text-accent" aria-hidden="true" />
              )}
              <span>{toast.message}</span>
            </div>
            <button
              type="button"
              onClick={() => dismissToast(toast.id)}
              className="inline-flex min-h-[28px] min-w-[28px] items-center justify-center rounded-sm hover:opacity-80"
              aria-label="Dismiss notification"
            >
              <X className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
