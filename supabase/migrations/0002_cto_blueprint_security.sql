-- ==============================================================================
-- RAMPRS CTO Blueprint Security Migration
-- Argon2id + TOTP 2FA + 8 Recovery Codes + 5-Person Admin Quorum + Audit Logs
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.user_security (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  password_hash TEXT NOT NULL,
  pin_hash TEXT NOT NULL,
  totp_secret_encrypted TEXT,
  is_2fa_enabled BOOLEAN NOT NULL DEFAULT false,
  last_2fa_verified_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.recovery_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  code_hash TEXT NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_recovery_codes_user_id ON public.recovery_codes(user_id);

CREATE TABLE IF NOT EXISTS public.admin_custodians (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  custodian_code TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  role_title TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.security_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  ip_address TEXT,
  user_agent TEXT,
  metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_security_audit_logs_created_at ON public.security_audit_logs(created_at DESC);

-- Enable Row Level Security (strict zero-trust: secrets only accessible via service_role on apps/api)
ALTER TABLE public.user_security ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_custodians ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_audit_logs ENABLE ROW LEVEL SECURITY;

-- Only admins can view audit logs or custodian directory (no client can read user_security or recovery_codes hashes)
CREATE POLICY "Admins can view security audit logs"
  ON public.security_audit_logs FOR SELECT
  USING (public.is_admin());

CREATE POLICY "Admins can view custodians"
  ON public.admin_custodians FOR SELECT
  USING (public.is_admin());

-- Seed 5 default Custodians (can be updated via Admin / SQL)
INSERT INTO public.admin_custodians (custodian_code, full_name, email, role_title)
VALUES
  ('CUSTODIAN-1', 'Primary Admin', 'custodian1@ramprs.com', 'Primary Admin'),
  ('CUSTODIAN-2', 'Security Lead', 'custodian2@ramprs.com', 'Security Lead'),
  ('CUSTODIAN-3', 'Lead Engineer', 'custodian3@ramprs.com', 'Lead Engineer'),
  ('CUSTODIAN-4', 'Operations Head', 'custodian4@ramprs.com', 'Operations Head'),
  ('CUSTODIAN-5', 'Compliance & Audit', 'custodian5@ramprs.com', 'Compliance / Audit')
ON CONFLICT (custodian_code) DO NOTHING;
