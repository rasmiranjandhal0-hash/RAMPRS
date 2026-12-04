import crypto from 'crypto';
import { Response } from 'express';
import { redis } from '../lib/redis.js';
import { signHmacToken, verifyHmacToken } from '../lib/crypto.js';
import { env } from '../config/env.js';

export const SESSION_COOKIE_NAME = 'ramprs_session';
const STANDARD_SESSION_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const ADMIN_SESSION_TTL_SECONDS = 60 * 15; // 15-minute hard expiry for Admin

export interface RedisSessionRecord {
  sessionId: string;
  userId: string;
  role: string;
  status: 'ACTIVE' | 'LOCKED';
  ip: string;
  userAgent: string;
  isAdminIsolated: boolean;
  createdAt: number;
  expiresAt: number;
}

export async function issueRotatedSession(
  res: Response,
  params: {
    userId: string;
    role: string;
    ip: string;
    userAgent: string;
    isAdminIsolated?: boolean;
  }
): Promise<{ sessionId: string; token: string; expiresAt: number }> {
  const sessionId = crypto.randomUUID();
  const isAdminIsolated = Boolean(params.isAdminIsolated);
  const ttl = isAdminIsolated ? ADMIN_SESSION_TTL_SECONDS : STANDARD_SESSION_TTL_SECONDS;
  const now = Date.now();
  const expiresAt = now + ttl * 1000;

  const record: RedisSessionRecord = {
    sessionId,
    userId: params.userId,
    role: params.role,
    status: 'ACTIVE',
    ip: params.ip,
    userAgent: params.userAgent,
    isAdminIsolated,
    createdAt: now,
    expiresAt,
  };

  await redis.set(`session:${sessionId}`, JSON.stringify(record), 'EX', ttl);

  const token = signHmacToken(
    {
      sub: params.userId,
      sid: sessionId,
      purpose: isAdminIsolated ? 'admin_session' : 'session',
      role: params.role,
    },
    ttl
  );

  res.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: env.NODE_ENV === 'production',
    sameSite: 'strict',
    maxAge: ttl * 1000,
    path: '/',
  });

  return { sessionId, token, expiresAt };
}

export async function getSessionFromToken(token: string | undefined): Promise<RedisSessionRecord | null> {
  if (!token) return null;
  const decoded = verifyHmacToken(token);
  if (!decoded || (decoded.purpose !== 'session' && decoded.purpose !== 'admin_session')) {
    return null;
  }
  const raw = await redis.get(`session:${decoded.sid}`);
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw) as RedisSessionRecord;
    if (Date.now() > parsed.expiresAt) {
      await redis.del(`session:${decoded.sid}`);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export async function lockRedisSession(sessionId: string): Promise<boolean> {
  const raw = await redis.get(`session:${sessionId}`);
  if (!raw) return false;
  const parsed = JSON.parse(raw) as RedisSessionRecord;
  parsed.status = 'LOCKED';
  const remainingSec = Math.max(1, Math.floor((parsed.expiresAt - Date.now()) / 1000));
  await redis.set(`session:${sessionId}`, JSON.stringify(parsed), 'EX', remainingSec);
  return true;
}

export async function unlockRedisSession(sessionId: string): Promise<boolean> {
  const raw = await redis.get(`session:${sessionId}`);
  if (!raw) return false;
  const parsed = JSON.parse(raw) as RedisSessionRecord;
  parsed.status = 'ACTIVE';
  const remainingSec = Math.max(1, Math.floor((parsed.expiresAt - Date.now()) / 1000));
  await redis.set(`session:${sessionId}`, JSON.stringify(parsed), 'EX', remainingSec);
  await redis.del(`unlock:attempts:${sessionId}`);
  return true;
}

export async function recordUnlockFailure(sessionId: string): Promise<{
  attempts: number;
  revoked: boolean;
}> {
  const key = `unlock:attempts:${sessionId}`;
  const attempts = await redis.incr(key);
  if (attempts === 1) await redis.expire(key, 900);
  if (attempts >= 3) {
    await revokeRedisSession(sessionId);
    await redis.del(key);
    return { attempts, revoked: true };
  }
  return { attempts, revoked: false };
}

export async function revokeRedisSession(sessionId: string, res?: Response): Promise<void> {
  await redis.del(`session:${sessionId}`);
  if (res) {
    res.clearCookie(SESSION_COOKIE_NAME, {
      httpOnly: true,
      secure: env.NODE_ENV === 'production',
      sameSite: 'strict',
      path: '/',
    });
  }
}
