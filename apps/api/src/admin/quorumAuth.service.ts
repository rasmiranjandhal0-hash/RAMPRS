import crypto from 'crypto';
import { redis } from '../lib/redis.js';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import { resendClient } from '../lib/resend.js';
import { env } from '../config/env.js';

const REQUIRED_CUSTODIANS = 5;
const QUORUM_TTL_SECONDS = 300; // 5-minute strict approval window

interface QuorumRedisState {
  adminId: string;
  ip: string;
  otpMap: Record<string, string>;
  verified: string[];
  expiresAt: number;
}

async function dispatchOutOfBandOtp(
  custodianId: string,
  otp: string,
  context: { adminId: string; ip: string; challengeId: string }
): Promise<void> {
  const { data: custodian } = await supabaseAdmin
    .from('admin_custodians')
    .select('email, full_name')
    .eq('custodian_code', custodianId)
    .single();

  if (custodian?.email && env.RESEND_API_KEY && !env.RESEND_API_KEY.startsWith('re_dummy')) {
    try {
      await resendClient.emails.send({
        from: env.RESEND_FROM_EMAIL,
        to: custodian.email,
        subject: `[RAMPRS ADMIN QUORUM] 6-Digit Authorization OTP`,
        html: `<p>Hello ${custodian.full_name},</p><p>Admin <strong>${context.adminId}</strong> initiated a 5-person Admin Quorum from IP <code>${context.ip}</code> (Challenge: <code>${context.challengeId}</code>).</p><p>Your single-use 6-digit OTP (valid 5 minutes): <strong style="font-size:20px;letter-spacing:4px;">${otp}</strong></p>`,
      });
    } catch {
      // Continue so audit log records dispatch even if email provider rejects sandbox domain
    }
  }

  if (env.NODE_ENV !== 'production') {
    console.info(
      `🔐 [DEV QUORUM OTP] Custodian=${custodianId} Challenge=${context.challengeId} OTP=${otp}`
    );
  }
}

async function alertAllCustodians(
  event: string,
  details: { challengeId: string; custodianId: string }
): Promise<void> {
  try {
    await supabaseAdmin.from('security_audit_logs').insert({
      event_type: event,
      metadata_json: details,
    });
  } catch {
    // Non-blocking audit insert
  }
  console.error(`🚨 SECURITY ALERT [${event}]:`, JSON.stringify(details));
}

export async function initiateAdminQuorum(
  adminId: string,
  custodianIds: string[],
  ip: string
): Promise<{ challengeId: string; expiresIn: number }> {
  if (new Set(custodianIds).size !== REQUIRED_CUSTODIANS) {
    throw new Error('EXACTLY_5_DISTINCT_CUSTODIANS_REQUIRED');
  }

  const challengeId = crypto.randomUUID();
  const key = `admin:quorum:${challengeId}`;

  // Generate 5 independent, cryptographically random 6-digit OTPs
  const otpMap: Record<string, string> = {};
  for (const cid of custodianIds) {
    const otp = crypto.randomInt(100000, 999999).toString();
    otpMap[cid] = crypto.createHash('sha256').update(otp).digest('hex');
    await dispatchOutOfBandOtp(cid, otp, { adminId, ip, challengeId });
  }

  const state: QuorumRedisState = {
    adminId,
    ip,
    otpMap,
    verified: [],
    expiresAt: Date.now() + QUORUM_TTL_SECONDS * 1000,
  };

  await redis.set(key, JSON.stringify(state), 'EX', QUORUM_TTL_SECONDS);
  return { challengeId, expiresIn: QUORUM_TTL_SECONDS };
}

export async function verifyCustodianStep(
  challengeId: string,
  custodianId: string,
  submittedOtp: string
): Promise<{
  adminId: string;
  verifiedCount: number;
  requiredCount: number;
  quorumComplete: boolean;
}> {
  const key = `admin:quorum:${challengeId}`;
  const raw = await redis.get(key);
  if (!raw) throw new Error('QUORUM_EXPIRED_OR_INVALID');

  const state = JSON.parse(raw) as QuorumRedisState;
  const expectedHash = state.otpMap[custodianId];
  if (!expectedHash) throw new Error('UNAUTHORIZED_CUSTODIAN');

  const submittedHash = crypto.createHash('sha256').update(submittedOtp).digest('hex');
  const isMatch = crypto.timingSafeEqual(
    Buffer.from(expectedHash),
    Buffer.from(submittedHash)
  );

  if (!isMatch) {
    await redis.del(key); // Instant abort on any tampered/invalid OTP
    await alertAllCustodians('ADMIN_QUORUM_FAILED_ABORTED', { challengeId, custodianId });
    throw new Error('INVALID_OTP_QUORUM_ABORTED');
  }

  if (!state.verified.includes(custodianId)) {
    state.verified.push(custodianId);
  }
  delete state.otpMap[custodianId]; // Enforce strict single-use OTP

  const remainingTtl = Math.max(1, Math.floor((state.expiresAt - Date.now()) / 1000));
  const quorumComplete = state.verified.length >= REQUIRED_CUSTODIANS;

  if (quorumComplete) {
    await redis.del(key);
  } else {
    await redis.set(key, JSON.stringify(state), 'EX', remainingTtl);
  }

  return {
    adminId: state.adminId,
    verifiedCount: state.verified.length,
    requiredCount: REQUIRED_CUSTODIANS,
    quorumComplete,
  };
}
