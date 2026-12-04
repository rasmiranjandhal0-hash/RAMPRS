import { Request, Response, NextFunction } from 'express';
import { User } from '@supabase/supabase-js';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import { UserRole } from '@ramprs/shared';
import { getSessionFromToken, SESSION_COOKIE_NAME } from '../auth/session.service.js';

export interface AuthenticatedRequest extends Request {
  user?: User;
  userRole?: UserRole;
  sellerProfileId?: string;
  sessionId?: string;
  isAdminIsolated?: boolean;
}

/**
 * Global Session-Freeze Guard (CTO Blueprint Gate 3):
 * Any API request carrying a LOCKED Redis session immediately returns HTTP 423 Locked.
 */
export async function enforceSessionLock(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  if (req.path.startsWith('/api/auth/unlock') || req.path.startsWith('/api/auth/logout') || req.path === '/health') {
    next();
    return;
  }

  const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  if (!cookieToken) {
    next();
    return;
  }

  const session = await getSessionFromToken(cookieToken);
  if (session && session.status === 'LOCKED') {
    res.status(423).json({
      error: 'SESSION_LOCKED',
      message: 'Session is frozen due to inactivity. Unlock with PIN, passkey, or TOTP.',
    });
    return;
  }

  next();
}

export async function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  try {
    // 1. Prefer Zero-Trust HttpOnly Redis-backed session cookie
    const cookieToken = req.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (cookieToken) {
      const session = await getSessionFromToken(cookieToken);
      if (!session) {
        res.status(401).json({ error: 'Unauthorized: Invalid or expired session cookie' });
        return;
      }
      if (session.status === 'LOCKED') {
        res.status(423).json({ error: 'SESSION_LOCKED' });
        return;
      }
      const { data: userRes } = await supabaseAdmin.auth.admin.getUserById(session.userId);
      if (!userRes?.user) {
        res.status(401).json({ error: 'Unauthorized: Session user not found' });
        return;
      }
      req.user = userRes.user;
      req.userRole = session.role as UserRole;
      req.sessionId = session.sessionId;
      req.isAdminIsolated = session.isAdminIsolated;
      next();
      return;
    }

    // 2. Fallback to Bearer JWT (for mobile / Supabase SSR callers)
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Unauthorized: Missing or malformed Authorization header' });
      return;
    }

    const token = authHeader.split(' ')[1];
    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);

    if (error || !user) {
      res.status(401).json({ error: 'Unauthorized: Invalid or expired access token' });
      return;
    }

    req.user = user;
    next();
  } catch (err) {
    console.error('requireAuth error:', err);
    res.status(500).json({ error: 'Internal Server Error during auth check' });
  }
}

export async function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  await requireAuth(req, res, async () => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const { data: profile, error } = await supabaseAdmin
        .from('profiles')
        .select('role')
        .eq('id', req.user.id)
        .single();

      if (error || !profile) {
        res.status(403).json({ error: 'Forbidden: Profile not found' });
        return;
      }

      if (profile.role !== 'admin' && profile.role !== 'staff') {
        res.status(403).json({ error: 'Forbidden: Requires admin or staff privileges' });
        return;
      }

      req.userRole = profile.role as UserRole;
      next();
    } catch (err) {
      console.error('requireAdmin error:', err);
      res.status(500).json({ error: 'Internal Server Error during admin verification' });
    }
  });
}

async function loadProfileRole(userId: string): Promise<UserRole | null> {
  const { data: profile, error } = await supabaseAdmin
    .from('profiles')
    .select('role')
    .eq('id', userId)
    .single();

  if (error || !profile) return null;
  return profile.role as UserRole;
}

function denyPortalAccess(res: Response, allowed: UserRole[], actual: UserRole | null): void {
  res.status(403).json({
    error: 'Forbidden: This endpoint belongs to a different portal',
    allowed_roles: allowed,
    your_role: actual,
  });
}

/**
 * Strict portal isolation: the endpoint is reachable only by the listed roles.
 * A seller cannot call customer endpoints, a customer cannot call seller or
 * admin endpoints, and no role can escalate through another portal's surface.
 */
export function requireRole(...allowed: UserRole[]) {
  return async (
    req: AuthenticatedRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    await requireAuth(req, res, async () => {
      try {
        if (!req.user) {
          res.status(401).json({ error: 'Unauthorized' });
          return;
        }

        const role = await loadProfileRole(req.user.id);
        if (!role) {
          res.status(403).json({ error: 'Forbidden: Profile not found' });
          return;
        }

        if (!allowed.includes(role)) {
          denyPortalAccess(res, allowed, role);
          return;
        }

        req.userRole = role;
        next();
      } catch (err) {
        console.error('requireRole error:', err);
        res.status(500).json({ error: 'Internal Server Error during role verification' });
      }
    });
  };
}

/**
 * Seller Central portal guard. Verifies the caller has the 'seller' role AND
 * owns an approved seller profile, and attaches the profile id so downstream
 * handlers can scope every query to this tenant (req.sellerProfileId).
 */
export async function requireSeller(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  await requireRole('seller')(req, res, async () => {
    try {
      if (!req.user) {
        res.status(401).json({ error: 'Unauthorized' });
        return;
      }

      const { data: seller, error } = await supabaseAdmin
        .from('seller_profiles')
        .select('id, kyc_status')
        .eq('user_id', req.user.id)
        .single();

      if (error || !seller) {
        res.status(403).json({ error: 'Forbidden: No seller profile exists for this account' });
        return;
      }

      if (seller.kyc_status === 'SUSPENDED' || seller.kyc_status === 'REJECTED') {
        res.status(403).json({ error: 'Forbidden: Seller account is not in good standing' });
        return;
      }

      req.sellerProfileId = seller.id;
      next();
    } catch (err) {
      console.error('requireSeller error:', err);
      res.status(500).json({ error: 'Internal Server Error during seller verification' });
    }
  });
}

