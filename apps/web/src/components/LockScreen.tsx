'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { Lock, ShieldAlert, KeyRound } from 'lucide-react';
import { useRouter } from 'next/navigation';

interface LockScreenProps {
  /** Idle threshold in milliseconds (default: 5 minutes for storefront, 2 minutes for admin) */
  idleTimeoutMs?: number;
  /** Whether this overlay is guarding the isolated Admin Console */
  isAdmin?: boolean;
}

export function LockScreen({ idleTimeoutMs = 5 * 60 * 1000, isAdmin = false }: LockScreenProps) {
  const router = useRouter();
  const prefersReducedMotion = useReducedMotion();
  const [isLocked, setIsLocked] = useState(false);
  const [code, setCode] = useState('');
  const [method, setMethod] = useState<'pin' | 'totp'>('pin');
  const [error, setError] = useState<string | null>(null);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number>(3);
  const [submitting, setSubmitting] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

  const triggerLock = useCallback(async () => {
    try {
      const res = await fetch(`${apiUrl}/api/auth/session`, { credentials: 'include' });
      const data = (await res.json()) as { authenticated?: boolean };
      if (!data.authenticated) return;

      await fetch(`${apiUrl}/api/auth/lock`, {
        method: 'POST',
        credentials: 'include',
      });
      setIsLocked(true);
      setError(null);
    } catch {
      // If API is unreachable, do not lock unauthenticated guests
    }
  }, [apiUrl]);

  const resetTimer = useCallback(() => {
    if (isLocked) return;
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      void triggerLock();
    }, idleTimeoutMs);
  }, [idleTimeoutMs, isLocked, triggerLock]);

  useEffect(() => {
    // Check if session is already locked on mount (e.g. page refresh while locked)
    void (async () => {
      try {
        const res = await fetch(`${apiUrl}/api/auth/session`, { credentials: 'include' });
        const data = (await res.json()) as { authenticated?: boolean; status?: string };
        if (data.authenticated && data.status === 'LOCKED') {
          setIsLocked(true);
        }
      } catch {
        // Ignore network errors on initial check
      }
    })();

    const events: Array<keyof WindowEventMap> = [
      'pointerdown',
      'keydown',
      'touchstart',
      'mousemove',
    ];

    const onActivity = () => resetTimer();
    events.forEach((ev) => window.addEventListener(ev, onActivity, { passive: true }));
    resetTimer();

    const onManualLock = () => {
      void triggerLock();
    };
    window.addEventListener('ramprs:lock-session', onManualLock);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      events.forEach((ev) => window.removeEventListener(ev, onActivity));
      window.removeEventListener('ramprs:lock-session', onManualLock);
    };
  }, [apiUrl, resetTimer, triggerLock]);

  async function handleUnlock(e: React.FormEvent) {
    e.preventDefault();
    if (code.length !== 6) {
      setError('Enter a 6-digit PIN or TOTP code.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch(`${apiUrl}/api/auth/unlock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pin_or_totp: code, method }),
      });

      const data = (await res.json()) as {
        status?: string;
        error?: string;
        revoked?: boolean;
        attempts_remaining?: number;
      };

      if (res.ok && data.status === 'ACTIVE') {
        setIsLocked(false);
        setCode('');
        setAttemptsRemaining(3);
        resetTimer();
        return;
      }

      if (data.revoked) {
        setIsLocked(false);
        router.push(isAdmin ? '/admin/quorum' : '/login?reason=session_revoked');
        return;
      }

      setAttemptsRemaining(data.attempts_remaining ?? Math.max(0, attemptsRemaining - 1));
      setError('Invalid verification code. Session will revoke after 3 failures.');
      setCode('');
    } catch {
      setError('Network error while verifying unlock credentials.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AnimatePresence>
      {isLocked && (
        <motion.div
          role="dialog"
          aria-modal="true"
          aria-label="Session Lock Screen"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={
            prefersReducedMotion
              ? { duration: 0.01 }
              : { type: 'spring', stiffness: 220, damping: 26 }
          }
          className="fixed inset-0 z-[9999] flex items-center justify-center bg-zinc-950/90 backdrop-blur-2xl p-6"
        >
          <motion.div
            initial={prefersReducedMotion ? undefined : { scale: 0.96, y: 12 }}
            animate={{ scale: 1, y: 0 }}
            exit={prefersReducedMotion ? undefined : { scale: 0.96, y: 12 }}
            transition={{ type: 'spring', stiffness: 220, damping: 26 }}
            className="w-full max-w-md border border-zinc-800 bg-zinc-950 p-8 text-white shadow-2xl"
          >
            <div className="flex items-center justify-between mb-6">
              <div className="flex items-center gap-3">
                <div className="flex h-10 w-10 items-center justify-center border border-[#f27319]/40 bg-[#f27319]/10 text-[#f27319]">
                  <Lock className="h-5 w-5" />
                </div>
                <div>
                  <p className="text-[10px] font-bold uppercase tracking-[0.25em] text-[#f27319]">
                    {isAdmin ? 'Admin Perimeter Frozen' : 'Zero-Trust Lock Screen'}
                  </p>
                  <h2 className="text-lg font-semibold tracking-tight">Session Locked (HTTP 423)</h2>
                </div>
              </div>
              <span className="text-[10px] font-mono uppercase tracking-widest text-zinc-400">
                {attemptsRemaining}/3 Left
              </span>
            </div>

            <p className="text-xs leading-relaxed text-zinc-400 mb-6">
              Your workspace state is preserved, but API access is frozen due to inactivity. Re-verify
              with your 6-digit PIN or Authenticator TOTP to resume.
            </p>

            <div className="grid grid-cols-2 gap-2 mb-5">
              <button
                type="button"
                onClick={() => setMethod('pin')}
                className={`py-2 text-[11px] font-bold uppercase tracking-widest border transition-colors ${
                  method === 'pin'
                    ? 'border-[#f27319] bg-[#f27319]/15 text-white'
                    : 'border-zinc-800 text-zinc-400 hover:border-zinc-700'
                }`}
              >
                6-Digit PIN
              </button>
              <button
                type="button"
                onClick={() => setMethod('totp')}
                className={`py-2 text-[11px] font-bold uppercase tracking-widest border transition-colors ${
                  method === 'totp'
                    ? 'border-[#f27319] bg-[#f27319]/15 text-white'
                    : 'border-zinc-800 text-zinc-400 hover:border-zinc-700'
                }`}
              >
                Authenticator TOTP
              </button>
            </div>

            <form onSubmit={handleUnlock} className="space-y-4">
              <div>
                <label className="sr-only" htmlFor="ramprs-unlock-code">
                  Verification Code
                </label>
                <div className="relative">
                  <KeyRound className="absolute left-3.5 top-3.5 h-4 w-4 text-zinc-500" />
                  <input
                    id="ramprs-unlock-code"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    placeholder={method === 'pin' ? '••••••' : '6-digit TOTP'}
                    autoFocus
                    className="w-full border border-zinc-800 bg-zinc-900 pl-10 pr-4 py-3 text-center font-mono text-lg tracking-[0.5em] text-white focus:border-[#f27319] focus:outline-none"
                  />
                </div>
              </div>

              {error && (
                <div className="flex items-start gap-2 border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-300">
                  <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
                  <span>{error}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={submitting || code.length !== 6}
                className="w-full bg-[#f27319] py-3 text-xs font-bold uppercase tracking-[0.2em] text-zinc-950 transition-opacity hover:opacity-90 disabled:opacity-40"
              >
                {submitting ? 'Verifying...' : 'Unlock Session'}
              </button>
            </form>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
