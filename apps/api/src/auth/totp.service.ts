import { authenticator } from 'otplib';
import { redis } from '../lib/redis.js';
import { decryptAes256Gcm, encryptAes256Gcm } from '../lib/crypto.js';

authenticator.options = { window: 1, step: 30 };

export function generateTotpSetup(email: string): {
  secret: string;
  encryptedSecret: string;
  otpauthUrl: string;
} {
  const secret = authenticator.generateSecret();
  const encryptedSecret = encryptAes256Gcm(secret);
  const otpauthUrl = authenticator.keyuri(email, 'RAMPRS Zero-Trust', secret);
  return { secret, encryptedSecret, otpauthUrl };
}

export async function verifyTwoFactorToken(
  userId: string,
  token: string,
  encryptedSecret: string
): Promise<boolean> {
  const attemptKey = `2fa:attempts:${userId}`;
  const attempts = await redis.incr(attemptKey);
  if (attempts === 1) await redis.expire(attemptKey, 900); // 15-min window
  if (attempts > 5) throw new Error('ACCOUNT_LOCKED_TOO_MANY_ATTEMPTS');

  const secret = decryptAes256Gcm(encryptedSecret); // Server-side KMS/AES key
  const isValid = authenticator.verify({ token, secret });

  if (!isValid) throw new Error('INVALID_2FA_CODE');
  await redis.del(attemptKey);
  return true;
}
