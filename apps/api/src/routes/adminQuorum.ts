import { Router, Request, Response } from 'express';
import {
  InitiateQuorumRequestSchema,
  VerifyCustodianStepRequestSchema,
} from '@ramprs/shared';
import { initiateAdminQuorum, verifyCustodianStep } from '../admin/quorumAuth.service.js';
import { issueRotatedSession } from '../auth/session.service.js';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';

export const adminQuorumRouter: Router = Router();

function getClientIp(req: Request): string {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || 'unknown';
}

/**
 * GET /api/admin/quorum/custodians
 * Returns the 5 authorized custodians for the 5-of-5 Admin Quorum.
 */
adminQuorumRouter.get('/custodians', async (_req: Request, res: Response): Promise<void> => {
  const { data } = await supabaseAdmin
    .from('admin_custodians')
    .select('custodian_code, full_name, role_title')
    .eq('is_active', true)
    .order('custodian_code', { ascending: true })
    .limit(5);

  const fallback = [
    { custodian_code: 'CUSTODIAN-1', full_name: 'Primary Admin', role_title: 'Primary Admin' },
    { custodian_code: 'CUSTODIAN-2', full_name: 'Security Lead', role_title: 'Security Lead' },
    { custodian_code: 'CUSTODIAN-3', full_name: 'Lead Engineer', role_title: 'Lead Engineer' },
    { custodian_code: 'CUSTODIAN-4', full_name: 'Operations Head', role_title: 'Operations Head' },
    { custodian_code: 'CUSTODIAN-5', full_name: 'Compliance & Audit', role_title: 'Compliance / Audit' },
  ];

  res.status(200).json({ custodians: data && data.length === 5 ? data : fallback });
});

/**
 * POST /api/admin/quorum/initiate
 */
adminQuorumRouter.post('/initiate', async (req: Request, res: Response): Promise<void> => {
  const parsed = InitiateQuorumRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid quorum initiation request', details: parsed.error.flatten() });
    return;
  }

  try {
    const result = await initiateAdminQuorum(
      parsed.data.admin_id,
      parsed.data.custodian_ids,
      getClientIp(req)
    );
    res.status(200).json(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'QUORUM_INIT_FAILED';
    res.status(400).json({ error: msg });
  }
});

/**
 * POST /api/admin/quorum/verify-step
 * Verifies one Custodian's 6-digit OTP. When all 5 pass, issues an isolated 15-min ADMIN_SUPER session.
 */
adminQuorumRouter.post('/verify-step', async (req: Request, res: Response): Promise<void> => {
  const parsed = VerifyCustodianStepRequestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid custodian OTP payload', details: parsed.error.flatten() });
    return;
  }

  try {
    const step = await verifyCustodianStep(
      parsed.data.challenge_id,
      parsed.data.custodian_id,
      parsed.data.submitted_otp
    );

    if (step.quorumComplete) {
      const session = await issueRotatedSession(res, {
        userId: step.adminId,
        role: 'admin',
        ip: getClientIp(req),
        userAgent: req.headers['user-agent'] || 'unknown',
        isAdminIsolated: true,
      });

      res.status(200).json({
        ...step,
        admin_unlocked: true,
        expires_at: session.expiresAt,
      });
      return;
    }

    res.status(200).json({
      ...step,
      admin_unlocked: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'QUORUM_VERIFY_FAILED';
    res.status(401).json({ error: msg, aborted: msg === 'INVALID_OTP_QUORUM_ABORTED' });
  }
});
