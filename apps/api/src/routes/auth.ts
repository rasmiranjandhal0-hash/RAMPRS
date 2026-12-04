import crypto from 'crypto';
import { Router, Request, Response } from 'express';
import {
  ZeroTrustLoginRequestSchema,
  ZeroTrustRegisterRequestSchema,
  TwoFactorVerifyRequestSchema,
  LockScreenUnlockRequestSchema,
} from '@ramprs/shared';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import { redis } from '../lib/redis.js';
import { env } from '../config/env.js';
import {
  generateRecoveryCodes,
  hashArgon2id,
  signHmacToken,
  verifyArgon2id,
  verifyHmacToken,
} from '../lib/crypto.js';
import { generateTotpSetup, verifyTwoFactorToken } from '../auth/totp.service.js';
import {
  SESSION_COOKIE_NAME,
  getSessionFromToken,
  issueRotatedSession,
  lockRedisSession,
  recordUnlockFailure,
  revokeRedisSession,
  unlockRedisSession,
} from '../auth/session.service.js';

export const authRouter: Router = Router();

const LOGIN_LOCKOUT_MAX = 5;
const LOGIN_LOCKOUT_TTL_SEC = 900; // 15 minutes
const PRE_AUTH_TTL_SEC = 180; // 3 minutes

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

async function logSecurityEvent(
  userId: string | null,
  eventType: string,
  req: Request,
  metadata: Record<string, unknown> = {}
) {
  try {
    await supabaseAdmin.from('security_audit_logs').insert({
      user_id: userId,
      event_type: eventType,
      ip_address: getClientIp(req),
      user_agent: req.headers['user-agent'] || 'unknown',
      metadata_json: metadata,
    });
  } catch {
    // Audit logging should not block response if table isn't migrated yet
  }
}

/**
 * POST /api/auth/send-email-otp
 * Generates a 6-digit OTP and triggers the n8n "RAMPRS" automation webhook
 * to send the OTP from rasmiranjandhal0@gmail.com to the entered email.
 */
authRouter.post('/send-email-otp', async (req: Request, res: Response): Promise<void> => {
  const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
  const fullName = typeof req.body?.full_name === 'string' ? req.body.full_name.trim() : '';

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    res.status(400).json({ error: 'Enter a valid email address first' });
    return;
  }

  const otp = crypto.randomInt(100000, 999999).toString();
  const otpHash = crypto.createHash('sha256').update(otp).digest('hex');

  await redis.set(`email_otp:${email}`, otpHash, 'EX', 60); // 60-second strict TTL

  try {
    const payload = JSON.stringify({
      email,
      otp,
      full_name: fullName || 'Member',
      sender: 'rasmiranjandhal0@gmail.com',
      purpose: 'EMAIL_OTP_VERIFICATION',
    });

    const postToN8n = (url: string) =>
      fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: AbortSignal.timeout(4000),
      });

    let n8nRes = await postToN8n(env.N8N_WEBHOOK_URL);
    if (n8nRes.status === 404) {
      const altUrl = env.N8N_WEBHOOK_URL.includes('/webhook-test/')
        ? env.N8N_WEBHOOK_URL.replace('/webhook-test/', '/webhook/')
        : env.N8N_WEBHOOK_URL.replace('/webhook/', '/webhook-test/');
      if (altUrl !== env.N8N_WEBHOOK_URL) {
        n8nRes = await postToN8n(altUrl);
      }
    }

    if (!n8nRes.ok) {
      const errText = await n8nRes.text();
      console.error(`❌ n8n RAMPRS webhook HTTP ${n8nRes.status}:`, errText);
      res.status(502).json({
        error: 'n8n RAMPRS automation failed to trigger. Ensure RAMPRS workflow is active in n8n (http://localhost:5678).',
      });
      return;
    }

    await logSecurityEvent(null, 'N8N_EMAIL_OTP_DISPATCHED', req, { email, ttl_seconds: 60 });
    res.status(200).json({
      sent: true,
      email,
      expires_in_seconds: 60,
      message: `60-second OTP dispatched from rasmiranjandhal0@gmail.com to ${email}`,
    });
  } catch (err) {
    console.error('❌ n8n RAMPRS webhook unreachable:', err);
    res.status(502).json({
      error: 'n8n RAMPRS automation is not reachable at N8N_WEBHOOK_URL.',
    });
  }
});

/**
 * POST /api/auth/verify-email-otp
 * Verifies the 6-digit email OTP sent via n8n RAMPRS automation.
 */
authRouter.post('/verify-email-otp', async (req: Request, res: Response): Promise<void> => {
  const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
  const otp = typeof req.body?.otp === 'string' ? req.body.otp.trim() : '';

  if (!email || !/^\d{6}$/.test(otp)) {
    res.status(400).json({ error: 'Valid email and 6-digit OTP are required' });
    return;
  }

  const storedHash = await redis.get(`email_otp:${email}`);
  if (!storedHash) {
    res.status(401).json({ error: 'Email OTP expired or not requested' });
    return;
  }

  const submittedHash = crypto.createHash('sha256').update(otp).digest('hex');
  const isMatch = crypto.timingSafeEqual(
    Buffer.from(storedHash),
    Buffer.from(submittedHash)
  );

  if (!isMatch) {
    res.status(401).json({ error: 'Invalid 6-digit email OTP' });
    return;
  }

  await redis.del(`email_otp:${email}`);
  await redis.set(`email_verified:${email}`, 'true', 'EX', 900); // 15-minute window to complete signup
  await logSecurityEvent(null, 'N8N_EMAIL_OTP_VERIFIED', req, { email });

  res.status(200).json({ verified: true, email });
});

/**
 * POST /api/auth/register
 * Registers user with Argon2id password + 6-digit Lock Screen PIN & enrolls TOTP 2FA.
 */
authRouter.post('/register', async (req: Request, res: Response): Promise<void> => {
  const parsed = ZeroTrustRegisterRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid registration payload', details: parsed.error.flatten() });
    return;
  }

  const { full_name, email, password, pin } = parsed.data;
  const normalizedEmail = email.toLowerCase().trim();

  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email: normalizedEmail,
    password,
    email_confirm: true,
    user_metadata: { full_name },
  });

  if (createError || !created.user) {
    res.status(400).json({ error: createError?.message || 'Unable to register user' });
    return;
  }

  const userId = created.user.id;
  const [passwordHash, pinHash] = await Promise.all([
    hashArgon2id(password),
    hashArgon2id(pin),
  ]);

  const totpSetup = generateTotpSetup(normalizedEmail);
  const recoveryPlain = generateRecoveryCodes(8);
  const recoveryRows = await Promise.all(
    recoveryPlain.map(async (code) => ({
      user_id: userId,
      code_hash: await hashArgon2id(code),
    }))
  );

  await supabaseAdmin.from('user_security').upsert({
    user_id: userId,
    password_hash: passwordHash,
    pin_hash: pinHash,
    totp_secret_encrypted: totpSetup.encryptedSecret,
    is_2fa_enabled: true,
  });

  await supabaseAdmin.from('recovery_codes').insert(recoveryRows);
  await logSecurityEvent(userId, 'ZERO_TRUST_REGISTER_AND_2FA_ENROLLED', req);

  res.status(201).json({
    user_id: userId,
    email: normalizedEmail,
    totp_secret: totpSetup.secret,
    otpauth_url: totpSetup.otpauthUrl,
    recovery_codes: recoveryPlain,
  });
});

/**
 * POST /api/auth/login
 * Step 1: Argon2id verification + Redis brute-force lockout (5 attempts / 15 min) -> 3-min pre_auth token.
 */
authRouter.post('/login', async (req: Request, res: Response): Promise<void> => {
  const parsed = ZeroTrustLoginRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid credentials format' });
    return;
  }

  const email = parsed.data.email.toLowerCase().trim();
  const lockoutKey = `login:attempts:${email}`;
  const attempts = Number((await redis.get(lockoutKey)) || '0');
  if (attempts >= LOGIN_LOCKOUT_MAX) {
    res.status(429).json({
      error: 'ACCOUNT_LOCKED_TOO_MANY_ATTEMPTS',
      message: 'Too many failed login attempts. Try again in 15 minutes.',
    });
    return;
  }

  // Look up user in Supabase Auth via profile or auth list
  const { data: userList } = await supabaseAdmin.auth.admin.listUsers();
  const matchedUser = userList?.users?.find((u) => u.email?.toLowerCase() === email);

  if (!matchedUser) {
    const next = await redis.incr(lockoutKey);
    if (next === 1) await redis.expire(lockoutKey, LOGIN_LOCKOUT_TTL_SEC);
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  const { data: secRow } = await supabaseAdmin
    .from('user_security')
    .select('password_hash, is_2fa_enabled, totp_secret_encrypted')
    .eq('user_id', matchedUser.id)
    .single();

  let passwordValid = false;
  if (secRow?.password_hash) {
    passwordValid = await verifyArgon2id(secRow.password_hash, parsed.data.password);
  }

  if (!passwordValid) {
    const next = await redis.incr(lockoutKey);
    if (next === 1) await redis.expire(lockoutKey, LOGIN_LOCKOUT_TTL_SEC);
    await logSecurityEvent(matchedUser.id, 'LOGIN_FAILED_ARGON2', req);
    res.status(401).json({ error: 'Invalid email or password' });
    return;
  }

  await redis.del(lockoutKey);

  const preAuthSid = crypto.randomUUID();
  const preAuthToken = signHmacToken(
    {
      sub: matchedUser.id,
      sid: preAuthSid,
      purpose: 'pre_auth',
    },
    PRE_AUTH_TTL_SEC
  );

  await redis.set(
    `pre_auth:${preAuthSid}`,
    JSON.stringify({ userId: matchedUser.id, email }),
    'EX',
    PRE_AUTH_TTL_SEC
  );

  res.status(200).json({
    requires_2fa: true,
    is_2fa_enrolled: Boolean(secRow?.is_2fa_enabled && secRow?.totp_secret_encrypted),
    pre_auth_token: preAuthToken,
    expires_in_seconds: PRE_AUTH_TTL_SEC,
  });
});

/**
 * POST /api/auth/2fa/enroll
 * Enrolls TOTP & generates 8 Argon2id-hashed single-use recovery codes for a pre_auth user.
 */
authRouter.post('/2fa/enroll', async (req: Request, res: Response): Promise<void> => {
  const preAuthToken = typeof req.body?.pre_auth_token === 'string' ? req.body.pre_auth_token : '';
  const decoded = verifyHmacToken(preAuthToken);
  if (!decoded || decoded.purpose !== 'pre_auth') {
    res.status(401).json({ error: 'Invalid or expired pre_auth token' });
    return;
  }

  const rawPre = await redis.get(`pre_auth:${decoded.sid}`);
  if (!rawPre) {
    res.status(401).json({ error: 'Pre-auth session expired' });
    return;
  }
  const { userId, email } = JSON.parse(rawPre) as { userId: string; email: string };

  const totpSetup = generateTotpSetup(email);
  const recoveryPlain = generateRecoveryCodes(8);
  const recoveryRows = await Promise.all(
    recoveryPlain.map(async (code) => ({
      user_id: userId,
      code_hash: await hashArgon2id(code),
    }))
  );

  await supabaseAdmin
    .from('user_security')
    .update({
      totp_secret_encrypted: totpSetup.encryptedSecret,
      is_2fa_enabled: true,
    })
    .eq('user_id', userId);

  await supabaseAdmin.from('recovery_codes').delete().eq('user_id', userId);
  await supabaseAdmin.from('recovery_codes').insert(recoveryRows);
  await logSecurityEvent(userId, '2FA_ENROLLED', req);

  res.status(200).json({
    totp_secret: totpSetup.secret,
    otpauth_url: totpSetup.otpauthUrl,
    recovery_codes: recoveryPlain,
  });
});

/**
 * POST /api/auth/2fa/verify
 * Verifies 6-digit TOTP (RFC 6238) or single-use recovery code, rotates session ID, sets HttpOnly cookie.
 */
authRouter.post('/2fa/verify', async (req: Request, res: Response): Promise<void> => {
  const parsed = TwoFactorVerifyRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid 2FA verification payload' });
    return;
  }

  const decoded = verifyHmacToken(parsed.data.pre_auth_token);
  if (!decoded || decoded.purpose !== 'pre_auth') {
    res.status(401).json({ error: 'PRE_AUTH_EXPIRED_OR_INVALID' });
    return;
  }

  const rawPre = await redis.get(`pre_auth:${decoded.sid}`);
  if (!rawPre) {
    res.status(401).json({ error: 'PRE_AUTH_EXPIRED_OR_INVALID' });
    return;
  }

  const userId = decoded.sub;

  if (parsed.data.is_recovery_code) {
    const { data: codes } = await supabaseAdmin
      .from('recovery_codes')
      .select('id, code_hash')
      .eq('user_id', userId)
      .is('used_at', null);

    let matchedCodeId: string | null = null;
    for (const row of codes || []) {
      if (await verifyArgon2id(row.code_hash, parsed.data.code.trim().toUpperCase())) {
        matchedCodeId = row.id;
        break;
      }
    }

    if (!matchedCodeId) {
      await logSecurityEvent(userId, 'RECOVERY_CODE_FAILED', req);
      res.status(401).json({ error: 'INVALID_RECOVERY_CODE' });
      return;
    }

    await supabaseAdmin
      .from('recovery_codes')
      .update({ used_at: new Date().toISOString() })
      .eq('id', matchedCodeId);
  } else {
    const { data: secRow } = await supabaseAdmin
      .from('user_security')
      .select('totp_secret_encrypted')
      .eq('user_id', userId)
      .single();

    if (!secRow?.totp_secret_encrypted) {
      res.status(400).json({ error: 'TOTP_NOT_ENROLLED' });
      return;
    }

    try {
      await verifyTwoFactorToken(userId, parsed.data.code.trim(), secRow.totp_secret_encrypted);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'INVALID_2FA_CODE';
      const status = msg === 'ACCOUNT_LOCKED_TOO_MANY_ATTEMPTS' ? 429 : 401;
      await logSecurityEvent(userId, '2FA_VERIFICATION_FAILED', req, { reason: msg });
      res.status(status).json({ error: msg });
      return;
    }
  }

  await redis.del(`pre_auth:${decoded.sid}`);

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('role, full_name')
    .eq('id', userId)
    .single();

  const role = profile?.role || 'customer';
  const session = await issueRotatedSession(res, {
    userId,
    role,
    ip: getClientIp(req),
    userAgent: req.headers['user-agent'] || 'unknown',
    isAdminIsolated: false,
  });

  await supabaseAdmin
    .from('user_security')
    .update({ last_2fa_verified_at: new Date().toISOString() })
    .eq('user_id', userId);

  await logSecurityEvent(userId, 'SESSION_ISSUED_2FA_VERIFIED', req, { role });

  res.status(200).json({
    authenticated: true,
    user: {
      id: userId,
      role,
      full_name: profile?.full_name || 'RAMPRS Member',
    },
    expires_at: session.expiresAt,
  });
});

/**
 * POST /api/auth/lock
 * Freezes the active Redis session as LOCKED (any subsequent API call returns HTTP 423 Locked).
 */
authRouter.post('/lock', async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = await getSessionFromToken(token);
  if (!session) {
    res.status(401).json({ error: 'No active session to lock' });
    return;
  }

  await lockRedisSession(session.sessionId);
  await logSecurityEvent(session.userId, 'SESSION_LOCKED_IDLE', req);
  res.status(200).json({ status: 'LOCKED' });
});

/**
 * POST /api/auth/unlock
 * Unlocks a LOCKED session via 6-digit PIN or fresh TOTP. 3 consecutive failures revoke the session.
 */
authRouter.post('/unlock', async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = await getSessionFromToken(token);
  if (!session) {
    res.status(401).json({ error: 'SESSION_EXPIRED_OR_REVOKED' });
    return;
  }

  const parsed = LockScreenUnlockRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Enter a valid 6-digit PIN or TOTP code' });
    return;
  }

  const { data: secRow } = await supabaseAdmin
    .from('user_security')
    .select('pin_hash, totp_secret_encrypted')
    .eq('user_id', session.userId)
    .single();

  let verified = false;
  if (parsed.data.method === 'totp' && secRow?.totp_secret_encrypted) {
    try {
      verified = await verifyTwoFactorToken(
        session.userId,
        parsed.data.pin_or_totp,
        secRow.totp_secret_encrypted
      );
    } catch {
      verified = false;
    }
  } else if (secRow?.pin_hash) {
    verified = await verifyArgon2id(secRow.pin_hash, parsed.data.pin_or_totp);
  }

  if (!verified) {
    const failure = await recordUnlockFailure(session.sessionId);
    if (failure.revoked) {
      await revokeRedisSession(session.sessionId, res);
      await logSecurityEvent(session.userId, 'SESSION_REVOKED_3_FAILED_UNLOCKS', req);
      res.status(401).json({
        error: 'SESSION_REVOKED_TOO_MANY_FAILURES',
        revoked: true,
        attempts: failure.attempts,
      });
      return;
    }

    res.status(401).json({
      error: 'INVALID_UNLOCK_CREDENTIALS',
      revoked: false,
      attempts_remaining: 3 - failure.attempts,
    });
    return;
  }

  await unlockRedisSession(session.sessionId);
  await logSecurityEvent(session.userId, 'SESSION_UNLOCKED', req);
  res.status(200).json({ status: 'ACTIVE' });
});

/**
 * GET /api/auth/session
 * Returns current zero-trust session status (ACTIVE / LOCKED / UNAUTHENTICATED).
 */
authRouter.get('/session', async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = await getSessionFromToken(token);
  if (!session) {
    res.status(200).json({ authenticated: false, status: 'UNAUTHENTICATED' });
    return;
  }
  res.status(200).json({
    authenticated: true,
    status: session.status,
    user_id: session.userId,
    role: session.role,
    is_admin_isolated: session.isAdminIsolated,
    expires_at: session.expiresAt,
  });
});

/**
 * POST /api/auth/logout
 */
authRouter.post('/logout', async (req: Request, res: Response): Promise<void> => {
  const token = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const session = await getSessionFromToken(token);
  if (session) {
    await revokeRedisSession(session.sessionId, res);
    await logSecurityEvent(session.userId, 'SESSION_LOGOUT', req);
  } else {
    res.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
  }
  res.status(200).json({ logged_out: true });
});
