'use client';

import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ShieldCheck, ShieldAlert, KeyRound, CheckCircle2, Lock } from 'lucide-react';
import { useRouter } from 'next/navigation';

interface Custodian {
  custodian_code: string;
  full_name: string;
  role_title: string;
}

export default function AdminQuorumPage() {
  const router = useRouter();
  const prefersReducedMotion = useReducedMotion();
  const [custodians, setCustodians] = useState<Custodian[]>([]);
  const [adminId, setAdminId] = useState('custodian-primary-admin');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [activeStep, setActiveStep] = useState(0);
  const [otp, setOtp] = useState('');
  const [verifiedCodes, setVerifiedCodes] = useState<string[]>([]);
  const [secondsLeft, setSecondsLeft] = useState(300);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch(`${apiUrl}/api/admin/quorum/custodians`);
        const data = (await res.json()) as { custodians?: Custodian[] };
        if (data.custodians) setCustodians(data.custodians);
      } catch {
        setError('Unable to reach RAMPRS API to load Custodian directory.');
      }
    })();
  }, [apiUrl]);

  useEffect(() => {
    if (!challengeId) return;
    const timer = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          setChallengeId(null);
          setError('5-minute quorum window expired. Re-initiate 5-of-5 verification.');
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [challengeId]);

  async function handleInitiate() {
    if (custodians.length !== 5) {
      setError('Exactly 5 distinct custodians must be loaded.');
      return;
    }
    setLoading(true);
    setError(null);
    setVerifiedCodes([]);
    setActiveStep(0);

    try {
      const res = await fetch(`${apiUrl}/api/admin/quorum/initiate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          admin_id: adminId,
          custodian_ids: custodians.map((c) => c.custodian_code),
        }),
      });
      const data = (await res.json()) as { challengeId?: string; expiresIn?: number; error?: string };
      if (!res.ok || !data.challengeId) {
        setError(data.error || 'Failed to initiate 5-person quorum.');
        return;
      }
      setChallengeId(data.challengeId);
      setSecondsLeft(data.expiresIn || 300);
    } catch {
      setError('Network error initiating quorum.');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyStep(e: React.FormEvent) {
    e.preventDefault();
    if (!challengeId || !custodians[activeStep]) return;

    setLoading(true);
    setError(null);

    try {
      const currentCustodian = custodians[activeStep];
      const res = await fetch(`${apiUrl}/api/admin/quorum/verify-step`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          challenge_id: challengeId,
          custodian_id: currentCustodian.custodian_code,
          submitted_otp: otp,
        }),
      });

      const data = (await res.json()) as {
        quorumComplete?: boolean;
        admin_unlocked?: boolean;
        aborted?: boolean;
        error?: string;
      };

      if (!res.ok) {
        if (data.aborted) {
          setChallengeId(null);
          setVerifiedCodes([]);
          setActiveStep(0);
          setError(
            'INVALID OTP: Quorum immediately ABORTED and all 5 custodians have been alerted.'
          );
        } else {
          setError(data.error || 'OTP verification failed.');
        }
        setOtp('');
        return;
      }

      setVerifiedCodes((prev) => [...prev, currentCustodian.custodian_code]);
      setOtp('');

      if (data.quorumComplete && data.admin_unlocked) {
        router.push('/admin');
        return;
      }

      setActiveStep((prev) => prev + 1);
    } catch {
      setError('Network error verifying custodian OTP.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-screen bg-zinc-950 text-white flex items-center justify-center p-6">
      <motion.div
        initial={prefersReducedMotion ? undefined : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 220, damping: 26 }}
        className="w-full max-w-2xl border border-zinc-800 bg-zinc-950 p-8 shadow-2xl"
      >
        <div className="flex items-center justify-between border-b border-zinc-800 pb-6 mb-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center border border-[#f27319]/40 bg-[#f27319]/10 text-[#f27319]">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <p className="text-[10px] font-bold uppercase tracking-[0.25em] text-[#f27319]">
                Isolated Admin Perimeter
              </p>
              <h1 className="text-xl font-bold tracking-tight">
                5-Person Custodian OTP Quorum (5-of-5)
              </h1>
            </div>
          </div>

          {challengeId && (
            <span className="border border-[#f27319]/40 bg-[#f27319]/10 px-3 py-1 font-mono text-xs text-[#f27319]">
              {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')}
            </span>
          )}
        </div>

        <p className="text-xs leading-relaxed text-zinc-400 mb-6">
          No single administrator can unilaterally unlock the RAMPRS Admin Console. All 5 distinct
          custodians must verify their single-use 6-digit OTP within a strict 5-minute window. Any
          invalid OTP aborts the challenge immediately.
        </p>

        {/* 5-Step Custodian Progress */}
        <div className="grid grid-cols-1 sm:grid-cols-5 gap-2 mb-8">
          {custodians.map((c, idx) => {
            const done = verifiedCodes.includes(c.custodian_code);
            const current = Boolean(challengeId) && idx === activeStep;
            return (
              <div
                key={c.custodian_code}
                className={`border p-3 text-left transition-colors ${
                  done
                    ? 'border-emerald-500/50 bg-emerald-500/10'
                    : current
                      ? 'border-[#f27319] bg-[#f27319]/10'
                      : 'border-zinc-800 bg-zinc-900/50'
                }`}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-mono text-zinc-400">STEP {idx + 1}</span>
                  {done && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
                </div>
                <p className="text-xs font-semibold truncate">{c.full_name}</p>
                <p className="text-[10px] text-zinc-500 truncate">{c.role_title}</p>
              </div>
            );
          })}
        </div>

        {error && (
          <div className="mb-6 flex items-start gap-2 border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
            <span>{error}</span>
          </div>
        )}

        {!challengeId ? (
          <div className="space-y-4">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-zinc-400 mb-2">
                Primary Admin Identifier
              </label>
              <input
                type="text"
                value={adminId}
                onChange={(e) => setAdminId(e.target.value)}
                className="w-full border border-zinc-800 bg-zinc-900 px-4 py-2.5 text-xs text-white focus:border-[#f27319] focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={handleInitiate}
              disabled={loading || custodians.length !== 5}
              className="w-full flex items-center justify-center gap-2 bg-[#f27319] py-3 text-xs font-bold uppercase tracking-[0.2em] text-zinc-950 hover:opacity-90 disabled:opacity-40"
            >
              <Lock className="h-4 w-4" />
              {loading ? 'Dispatching 5 Out-of-Band OTPs...' : 'Initiate 5-of-5 OTP Quorum'}
            </button>
          </div>
        ) : (
          <form onSubmit={handleVerifyStep} className="space-y-4">
            <div className="border border-zinc-800 bg-zinc-900/60 p-4">
              <p className="text-[10px] font-bold uppercase tracking-widest text-[#f27319] mb-1">
                Awaiting Step {activeStep + 1} of 5
              </p>
              <p className="text-sm font-semibold">
                {custodians[activeStep]?.full_name} ({custodians[activeStep]?.role_title})
              </p>
            </div>

            <div className="relative">
              <KeyRound className="absolute left-3.5 top-3.5 h-4 w-4 text-zinc-500" />
              <input
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Enter 6-digit Custodian OTP"
                autoFocus
                className="w-full border border-zinc-800 bg-zinc-900 pl-10 pr-4 py-3 text-center font-mono text-lg tracking-[0.5em] text-white focus:border-[#f27319] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading || otp.length !== 6}
              className="w-full bg-[#f27319] py-3 text-xs font-bold uppercase tracking-[0.2em] text-zinc-950 hover:opacity-90 disabled:opacity-40"
            >
              {loading ? 'Verifying...' : `Verify Custodian #${activeStep + 1}`}
            </button>
          </form>
        )}
      </motion.div>
    </div>
  );
}
