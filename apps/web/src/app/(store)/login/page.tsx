'use client';

import React, { Suspense, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { motion, useReducedMotion } from 'framer-motion';
import { Lock, KeyRound, ShieldCheck, AlertCircle, UserPlus, CheckCircle2 } from 'lucide-react';

function ZeroTrustLoginInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const redirectPath = searchParams.get('redirect') || '/account';
  const prefersReducedMotion = useReducedMotion();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [step, setStep] = useState<'credentials' | '2fa' | 'recovery_display'>('credentials');

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');

  const [preAuthToken, setPreAuthToken] = useState('');
  const [totpCode, setTotpCode] = useState('');
  const [useRecoveryCode, setUseRecoveryCode] = useState(false);

  const [enrolledSecret, setEnrolledSecret] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);

  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  // Email OTP verification via n8n RAMPRS automation (60-second TTL)
  const [emailOtpSent, setEmailOtpSent] = useState(false);
  const [emailOtpCode, setEmailOtpCode] = useState('');
  const [emailVerified, setEmailVerified] = useState(false);
  const [emailVerifyLoading, setEmailVerifyLoading] = useState(false);
  const [emailVerifyMsg, setEmailVerifyMsg] = useState('');
  const [otpSecondsLeft, setOtpSecondsLeft] = useState(0);

  useEffect(() => {
    if (!emailOtpSent || emailVerified || otpSecondsLeft <= 0) return;
    const timer = setInterval(() => {
      setOtpSecondsLeft((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [emailOtpSent, emailVerified, otpSecondsLeft]);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000';

  async function handleSendEmailOtp() {
    if (!email.trim()) {
      setErrorMsg('Please enter your email address before clicking Verify.');
      return;
    }
    setEmailVerifyLoading(true);
    setErrorMsg('');
    setEmailVerifyMsg('');

    try {
      const res = await fetch(`${apiUrl}/api/auth/send-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, full_name: fullName }),
      });
      const data = (await res.json()) as {
        sent?: boolean;
        expires_in_seconds?: number;
        message?: string;
        error?: string;
      };
      if (!res.ok || !data.sent) {
        setErrorMsg(data.error || 'Failed to trigger n8n RAMPRS email automation.');
        return;
      }
      setEmailOtpSent(true);
      setEmailOtpCode('');
      setOtpSecondsLeft(data.expires_in_seconds || 60);
      setEmailVerifyMsg(data.message || '60-second OTP sent to your email.');
    } catch {
      setErrorMsg('Network error triggering email verification.');
    } finally {
      setEmailVerifyLoading(false);
    }
  }

  async function handleConfirmEmailOtp() {
    if (emailOtpCode.length !== 6) {
      setErrorMsg('Enter the 6-digit OTP sent to your email.');
      return;
    }
    setEmailVerifyLoading(true);
    setErrorMsg('');

    try {
      const res = await fetch(`${apiUrl}/api/auth/verify-email-otp`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, otp: emailOtpCode }),
      });
      const data = (await res.json()) as { verified?: boolean; error?: string };
      if (!res.ok || !data.verified) {
        setErrorMsg(data.error || 'Invalid email OTP.');
        return;
      }
      setEmailVerified(true);
      setEmailOtpSent(false);
      setEmailVerifyMsg('Email verified via RAMPRS n8n automation.');
    } catch {
      setErrorMsg('Network error verifying email OTP.');
    } finally {
      setEmailVerifyLoading(false);
    }
  }

  async function handleRegister(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setErrorMsg('');

    try {
      const res = await fetch(`${apiUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          full_name: fullName,
          email,
          password,
          pin,
        }),
      });
      const data = (await res.json()) as {
        totp_secret?: string;
        recovery_codes?: string[];
        error?: string;
      };
      if (!res.ok) {
        setErrorMsg(data.error || 'Registration failed.');
        return;
      }
      setEnrolledSecret(data.totp_secret || '');
      setRecoveryCodes(data.recovery_codes || []);
      setStep('recovery_display');
    } catch {
      setErrorMsg('Network error during Zero-Trust registration.');
    } finally {
      setLoading(false);
    }
  }

  async function handleLoginStep1(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setErrorMsg('');

    try {
      const res = await fetch(`${apiUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      });

      const data = (await res.json()) as {
        pre_auth_token?: string;
        error?: string;
        message?: string;
      };

      if (!res.ok || !data.pre_auth_token) {
        setErrorMsg(data.message || data.error || 'Invalid email or password.');
        return;
      }

      setPreAuthToken(data.pre_auth_token);
      setStep('2fa');
    } catch {
      setErrorMsg('Network error verifying Argon2id credentials.');
    } finally {
      setLoading(false);
    }
  }

  async function handleVerify2fa(e: React.FormEvent) {
    e.preventDefault();
    setLoading(true);
    setErrorMsg('');

    try {
      const res = await fetch(`${apiUrl}/api/auth/2fa/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          pre_auth_token: preAuthToken,
          code: totpCode,
          is_recovery_code: useRecoveryCode,
        }),
      });

      const data = (await res.json()) as { authenticated?: boolean; error?: string };
      if (!res.ok || !data.authenticated) {
        setErrorMsg(data.error || 'Invalid 2FA verification code.');
        return;
      }

      router.push(redirectPath);
      router.refresh();
    } catch {
      setErrorMsg('Network error verifying TOTP 2FA.');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="min-h-[82vh] bg-[#09090b] text-white flex items-center justify-center px-6 py-16">
      <motion.div
        initial={prefersReducedMotion ? undefined : { opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ type: 'spring', stiffness: 220, damping: 26 }}
        className="w-full max-w-md border border-zinc-800 bg-zinc-950 p-8 shadow-2xl"
      >
        <div className="flex items-center gap-3 mb-6">
          <div className="flex h-10 w-10 items-center justify-center border border-[#f27319]/40 bg-[#f27319]/10 text-[#f27319]">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-[0.25em] text-[#f27319]">
              Argon2id + TOTP 2FA
            </p>
            <h1 className="text-xl font-bold tracking-tight">RAMPRS Zero-Trust Access</h1>
          </div>
        </div>

        {step === 'credentials' && (
          <div className="grid grid-cols-2 gap-2 mb-6">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg('');
              }}
              className={`py-2 text-[11px] font-bold uppercase tracking-widest border transition-colors ${
                mode === 'login'
                  ? 'border-[#f27319] bg-[#f27319]/15 text-white'
                  : 'border-zinc-800 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setErrorMsg('');
              }}
              className={`py-2 text-[11px] font-bold uppercase tracking-widest border transition-colors ${
                mode === 'register'
                  ? 'border-[#f27319] bg-[#f27319]/15 text-white'
                  : 'border-zinc-800 text-zinc-400 hover:border-zinc-700'
              }`}
            >
              Enroll Account
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="mb-5 flex items-start gap-2 border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-300">
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5 text-red-400" />
            <span>{errorMsg}</span>
          </div>
        )}

        {step === 'credentials' && mode === 'login' && (
          <form onSubmit={handleLoginStep1} className="space-y-4">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-zinc-400 mb-1.5">
                Email Address
              </label>
              <div className="flex gap-2">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (emailVerified) setEmailVerified(false);
                  }}
                  placeholder="member@ramprs.com"
                  className="flex-1 border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-white focus:border-[#f27319] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSendEmailOtp}
                  disabled={emailVerifyLoading || !email.trim()}
                  className={`px-4 py-2.5 text-[11px] font-bold uppercase tracking-widest border transition-colors ${
                    emailVerified
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                      : 'border-[#f27319] bg-[#f27319]/15 text-[#f27319] hover:bg-[#f27319] hover:text-zinc-950'
                  } disabled:opacity-40`}
                >
                  {emailVerifyLoading ? '...' : emailVerified ? 'Verified' : 'Verify'}
                </button>
              </div>

              {emailVerifyMsg && (
                <p className="mt-1.5 text-[11px] text-emerald-400">{emailVerifyMsg}</p>
              )}

              {emailOtpSent && !emailVerified && (
                <div className="mt-2.5 space-y-2">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={emailOtpCode}
                      onChange={(e) => setEmailOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder={otpSecondsLeft > 0 ? `OTP (${otpSecondsLeft}s)` : 'OTP Expired'}
                      className="flex-1 border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-mono tracking-[0.35em] text-white focus:border-[#f27319] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleConfirmEmailOtp}
                      disabled={emailVerifyLoading || emailOtpCode.length !== 6 || otpSecondsLeft === 0}
                      className="bg-emerald-500 px-3.5 py-2 text-[11px] font-bold uppercase tracking-widest text-zinc-950 hover:opacity-90 disabled:opacity-40"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={handleSendEmailOtp}
                      disabled={emailVerifyLoading || otpSecondsLeft > 0}
                      className="border border-zinc-700 px-3 py-2 text-[11px] font-bold uppercase tracking-widest text-zinc-200 hover:border-[#f27319] hover:text-[#f27319] disabled:opacity-40"
                    >
                      {otpSecondsLeft > 0 ? `Resend (${otpSecondsLeft}s)` : 'Resend'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-zinc-400 mb-1.5">
                Password
              </label>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••••••"
                className="w-full border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-white focus:border-[#f27319] focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full flex items-center justify-center gap-2 bg-[#f27319] py-3 text-xs font-bold uppercase tracking-[0.2em] text-zinc-950 hover:opacity-90 disabled:opacity-40"
            >
              <Lock className="h-3.5 w-3.5" />
              {loading ? 'Verifying Argon2id...' : 'Continue to 2FA Challenge'}
            </button>
          </form>
        )}

        {step === 'credentials' && mode === 'register' && (
          <form onSubmit={handleRegister} className="space-y-4">
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-zinc-400 mb-1.5">
                Full Name
              </label>
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Aarav Sharma"
                className="w-full border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-white focus:border-[#f27319] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-zinc-400 mb-1.5">
                Email Address
              </label>
              <div className="flex gap-2">
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => {
                    setEmail(e.target.value);
                    if (emailVerified) setEmailVerified(false);
                  }}
                  placeholder="member@ramprs.com"
                  className="flex-1 border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-white focus:border-[#f27319] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleSendEmailOtp}
                  disabled={emailVerifyLoading || !email.trim()}
                  className={`px-4 py-2.5 text-[11px] font-bold uppercase tracking-widest border transition-colors ${
                    emailVerified
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                      : 'border-[#f27319] bg-[#f27319]/15 text-[#f27319] hover:bg-[#f27319] hover:text-zinc-950'
                  } disabled:opacity-40`}
                >
                  {emailVerifyLoading ? '...' : emailVerified ? 'Verified' : 'Verify'}
                </button>
              </div>

              {emailVerifyMsg && (
                <p className="mt-1.5 text-[11px] text-emerald-400">{emailVerifyMsg}</p>
              )}

              {emailOtpSent && !emailVerified && (
                <div className="mt-2.5 space-y-2">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={6}
                      value={emailOtpCode}
                      onChange={(e) => setEmailOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder={otpSecondsLeft > 0 ? `OTP (${otpSecondsLeft}s)` : 'OTP Expired'}
                      className="flex-1 border border-zinc-700 bg-zinc-900 px-3 py-2 text-xs font-mono tracking-[0.35em] text-white focus:border-[#f27319] focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleConfirmEmailOtp}
                      disabled={emailVerifyLoading || emailOtpCode.length !== 6 || otpSecondsLeft === 0}
                      className="bg-emerald-500 px-3.5 py-2 text-[11px] font-bold uppercase tracking-widest text-zinc-950 hover:opacity-90 disabled:opacity-40"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={handleSendEmailOtp}
                      disabled={emailVerifyLoading || otpSecondsLeft > 0}
                      className="border border-zinc-700 px-3 py-2 text-[11px] font-bold uppercase tracking-widest text-zinc-200 hover:border-[#f27319] hover:text-[#f27319] disabled:opacity-40"
                    >
                      {otpSecondsLeft > 0 ? `Resend (${otpSecondsLeft}s)` : 'Resend'}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-zinc-400 mb-1.5">
                Password (min 12 chars)
              </label>
              <input
                type="password"
                required
                minLength={12}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs text-white focus:border-[#f27319] focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[10px] font-bold uppercase tracking-widest text-zinc-400 mb-1.5">
                Create Your 6-Digit Lock Screen PIN
              </label>
              <input
                type="password"
                inputMode="numeric"
                required
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="Choose any 6 digits (e.g. 123456)"
                className="w-full border border-zinc-800 bg-zinc-900 px-3.5 py-2.5 text-xs font-mono tracking-[0.2em] text-white placeholder:tracking-normal focus:border-[#f27319] focus:outline-none"
              />
              <p className="mt-1 text-[10px] text-zinc-500">
                You will use this 6-digit PIN to unlock the screen after inactivity.
              </p>
            </div>

            <button
              type="submit"
              disabled={loading || pin.length !== 6}
              className="w-full flex items-center justify-center gap-2 bg-[#f27319] py-3 text-xs font-bold uppercase tracking-[0.2em] text-zinc-950 hover:opacity-90 disabled:opacity-40"
            >
              <UserPlus className="h-3.5 w-3.5" />
              {loading ? 'Enrolling 2FA...' : 'Create Account & Generate 2FA'}
            </button>
          </form>
        )}

        {step === '2fa' && (
          <form onSubmit={handleVerify2fa} className="space-y-4">
            <p className="text-xs text-zinc-400">
              Primary Argon2id credentials verified. Enter your{' '}
              {useRecoveryCode ? 'single-use recovery code' : '6-digit TOTP authenticator code'} (3-minute window).
            </p>

            <div className="relative">
              <KeyRound className="absolute left-3.5 top-3.5 h-4 w-4 text-zinc-500" />
              <input
                type="text"
                required
                value={totpCode}
                onChange={(e) => setTotpCode(e.target.value)}
                placeholder={useRecoveryCode ? 'XXXX-XXXX' : '000000'}
                autoFocus
                className="w-full border border-zinc-800 bg-zinc-900 pl-10 pr-4 py-3 text-center font-mono text-base tracking-[0.35em] text-white focus:border-[#f27319] focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => {
                setUseRecoveryCode((v) => !v);
                setTotpCode('');
              }}
              className="text-[11px] text-zinc-400 underline hover:text-white"
            >
              {useRecoveryCode ? 'Use 6-digit Authenticator TOTP instead' : 'Use a single-use recovery code'}
            </button>

            <button
              type="submit"
              disabled={loading}
              className="w-full bg-[#f27319] py-3 text-xs font-bold uppercase tracking-[0.2em] text-zinc-950 hover:opacity-90 disabled:opacity-40"
            >
              {loading ? 'Issuing HttpOnly Session...' : 'Verify 2FA & Sign In'}
            </button>
          </form>
        )}

        {step === 'recovery_display' && (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-emerald-400 text-xs font-semibold">
              <CheckCircle2 className="h-4 w-4" />
              <span>2FA Enrolled. Save your TOTP secret & 8 single-use backup codes!</span>
            </div>

            <div className="border border-zinc-800 bg-zinc-900 p-3">
              <p className="text-[10px] uppercase tracking-widest text-zinc-400 mb-1">
                Authenticator TOTP Secret
              </p>
              <code className="text-xs font-mono text-[#f27319] break-all">{enrolledSecret}</code>
            </div>

            <div className="grid grid-cols-2 gap-2 border border-zinc-800 bg-zinc-900 p-3 font-mono text-xs">
              {recoveryCodes.map((c) => (
                <div key={c} className="text-zinc-200">
                  {c}
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                setMode('login');
                setStep('credentials');
              }}
              className="w-full bg-[#f27319] py-3 text-xs font-bold uppercase tracking-[0.2em] text-zinc-950 hover:opacity-90"
            >
              Proceed to Sign In
            </button>
          </div>
        )}
      </motion.div>
    </div>
  );
}

export default function LoginPage() {
  return (
    <Suspense fallback={<div className="min-h-[82vh] bg-[#09090b]" />}>
      <ZeroTrustLoginInner />
    </Suspense>
  );
}
