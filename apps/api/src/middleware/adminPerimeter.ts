import { Response, NextFunction } from 'express';
import { env } from '../config/env.js';
import { getSessionFromToken, SESSION_COOKIE_NAME } from '../auth/session.service.js';
import { AuthenticatedRequest } from './auth.js';

function getClientIp(req: AuthenticatedRequest): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

/**
 * Network Perimeter & Session Binding Guard for Isolated Admin Routes (Blueprint Section 5.1):
 * - Enforces optional ADMIN_IP_ALLOWLIST when configured
 * - If an isolated admin cookie session is present, enforces IP + User-Agent binding
 */
export async function enforceAdminPerimeter(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (req.path.startsWith('/quorum')) {
    next();
    return;
  }

  const allowlist = env.ADMIN_IP_ALLOWLIST.split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const clientIp = getClientIp(req);
  if (allowlist.length > 0 && !allowlist.includes(clientIp)) {
    res.status(403).json({ error: 'Forbidden: IP not in Admin Network Perimeter allowlist' });
    return;
  }

  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (cookieToken) {
    const session = await getSessionFromToken(cookieToken);
    if (session?.isAdminIsolated) {
      const ua = req.headers['user-agent'] || 'unknown';
      if (session.ip !== clientIp || session.userAgent !== ua) {
        res.status(401).json({
          error: 'ADMIN_SESSION_BINDING_MISMATCH',
          message: 'Admin session IP or User-Agent mismatch.',
        });
        return;
      }
    }
  }

  next();
}
