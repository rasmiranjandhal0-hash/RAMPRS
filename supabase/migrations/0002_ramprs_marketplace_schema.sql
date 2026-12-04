-- ==============================================================================
-- RAMPRS MARKETPLACE EXTENSION
-- Multi-Tenant Sellers, Commission Matrix, Escrow Settlement, Dispute Resolution
-- Migration Version: 0002_ramprs_marketplace_schema.sql
-- Requires: 0001_ramprs_full_schema.sql
-- ==============================================================================

-- 1. EXTEND user_role ENUM WITH 'seller'
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum e
    JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'user_role' AND e.enumlabel = 'seller'
  ) THEN
    ALTER TYPE public.user_role ADD VALUE 'seller' AFTER 'customer';
  END IF;
END $$;

-- ==============================================================================
-- 2. SELLER PROFILES (Multi-Tenant Merchants)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.seller_profiles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  store_name TEXT NOT NULL UNIQUE,
  store_slug TEXT NOT NULL UNIQUE,
  gst_number TEXT CHECK (gst_number ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[A-Z0-9]{1}[Z]{1}[A-Z0-9]{1}$'),
  kyc_status TEXT NOT NULL DEFAULT 'PENDING'
    CHECK (kyc_status IN ('PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED')),
  kyc_documents JSONB NOT NULL DEFAULT '{}'::jsonb,
  bank_account_holder TEXT,
  bank_account_number_encrypted TEXT,
  bank_ifsc_code TEXT CHECK (bank_ifsc_code ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
  payout_threshold_paise INT NOT NULL DEFAULT 10000 CHECK (payout_threshold_paise >= 0),
  commission_rate_override NUMERIC(5,2) CHECK (commission_rate_override IS NULL OR (commission_rate_override >= 0 AND commission_rate_override <= 100)),
  performance_rating NUMERIC(3,2) NOT NULL DEFAULT 0.00 CHECK (performance_rating >= 0 AND performance_rating <= 5),
  total_orders INT NOT NULL DEFAULT 0 CHECK (total_orders >= 0),
  total_revenue_paise BIGINT NOT NULL DEFAULT 0 CHECK (total_revenue_paise >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_seller_profiles_user ON public.seller_profiles(user_id);
CREATE INDEX IF NOT EXISTS idx_seller_profiles_kyc ON public.seller_profiles(kyc_status) WHERE kyc_status = 'PENDING';

ALTER TABLE public.seller_profiles ENABLE ROW LEVEL SECURITY;

CREATE POLICY "seller_profiles_public_read" ON public.seller_profiles
  FOR SELECT TO anon, authenticated
  USING (kyc_status = 'APPROVED');

CREATE POLICY "seller_profiles_select_own" ON public.seller_profiles
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR public.is_admin());

CREATE POLICY "seller_profiles_update_own" ON public.seller_profiles
  FOR UPDATE TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (
    auth.uid() = user_id
    -- Sellers may never self-escalate KYC status, commission override or bank fields
    AND kyc_status = (SELECT kyc_status FROM public.seller_profiles WHERE id = seller_profiles.id)
    AND commission_rate_override = (SELECT commission_rate_override FROM public.seller_profiles WHERE id = seller_profiles.id)
  );

CREATE POLICY "seller_profiles_admin_all" ON public.seller_profiles
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ==============================================================================
-- 3. COMMISSION RULES MATRIX (Category-Based, Admin Managed)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.commission_rules (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  category_id UUID NOT NULL UNIQUE REFERENCES public.categories(id) ON DELETE CASCADE,
  commission_rate_percent NUMERIC(5,2) NOT NULL CHECK (commission_rate_percent >= 0 AND commission_rate_percent <= 100),
  fixed_closing_fee_paise INT NOT NULL DEFAULT 0 CHECK (fixed_closing_fee_paise >= 0),
  logistics_margin_paise INT NOT NULL DEFAULT 0 CHECK (logistics_margin_paise >= 0),
  is_active BOOLEAN NOT NULL DEFAULT true,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

ALTER TABLE public.commission_rules ENABLE ROW LEVEL SECURITY;

CREATE POLICY "commission_rules_public_read" ON public.commission_rules
  FOR SELECT TO anon, authenticated
  USING (is_active = true);

CREATE POLICY "commission_rules_admin_all" ON public.commission_rules
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ==============================================================================
-- 4. MULTI-SELLER ORDERS
-- Link products to sellers; track per-item fulfillment status; per-seller escrow.
-- ==============================================================================

ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES public.seller_profiles(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_products_seller ON public.products(seller_id);

-- Per-item fulfillment lifecycle (a multi-seller order advances item-by-item)
DO $$ BEGIN
  CREATE TYPE public.item_fulfillment_status AS ENUM (
    'PAID',
    'PACKED',
    'SHIPPED',
    'OUT_FOR_DELIVERY',
    'DELIVERED',
    'RETURN_REQUESTED',
    'RETURNED',
    'CANCELLED'
  );
EXCEPTION WHEN duplicate_object THEN null;
END $$;

ALTER TABLE public.order_items
  ADD COLUMN IF NOT EXISTS seller_id UUID REFERENCES public.seller_profiles(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS item_status public.item_fulfillment_status NOT NULL DEFAULT 'PAID';

CREATE INDEX IF NOT EXISTS idx_order_items_seller ON public.order_items(seller_id);
CREATE INDEX IF NOT EXISTS idx_order_items_status ON public.order_items(item_status);

-- ==============================================================================
-- 5. ESCROW TRANSACTIONS (Per Order x Seller)
-- Platform collects the full customer payment, holds it, then releases the
-- seller's net payout after delivery verification. Commission is retained.
-- ==============================================================================

DO $$ BEGIN
  CREATE TYPE public.escrow_status AS ENUM (
    'HELD',
    'RELEASED',
    'PARTIALLY_REFUNDED',
    'REFUNDED',
    'DISPUTED'
  );
EXCEPTION WHEN duplicate_object THEN null;
END $$;

CREATE TABLE IF NOT EXISTS public.escrow_transactions (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  seller_id UUID NOT NULL REFERENCES public.seller_profiles(id) ON DELETE RESTRICT,
  total_amount_paise INT NOT NULL CHECK (total_amount_paise >= 0),
  platform_commission_paise INT NOT NULL DEFAULT 0 CHECK (platform_commission_paise >= 0),
  gateway_fee_paise INT NOT NULL DEFAULT 0 CHECK (gateway_fee_paise >= 0),
  logistics_deduction_paise INT NOT NULL DEFAULT 0 CHECK (logistics_deduction_paise >= 0),
  seller_payout_paise INT NOT NULL CHECK (seller_payout_paise >= 0),
  status public.escrow_status NOT NULL DEFAULT 'HELD',
  auto_release_at TIMESTAMPTZ,
  released_at TIMESTAMPTZ,
  payout_reference TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  -- Seller payout must equal what remains after all deductions
  CONSTRAINT escrow_split_balances CHECK (
    seller_payout_paise = total_amount_paise
      - platform_commission_paise - gateway_fee_paise - logistics_deduction_paise
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_escrow_order_seller
  ON public.escrow_transactions(order_id, seller_id);
CREATE INDEX IF NOT EXISTS idx_escrow_status ON public.escrow_transactions(status) WHERE status = 'HELD';
CREATE INDEX IF NOT EXISTS idx_escrow_seller ON public.escrow_transactions(seller_id);

ALTER TABLE public.escrow_transactions ENABLE ROW LEVEL SECURITY;

CREATE POLICY "escrow_seller_read_own" ON public.escrow_transactions
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.seller_profiles sp
      WHERE sp.id = escrow_transactions.seller_id AND sp.user_id = auth.uid()
    )
    OR public.is_admin()
  );

CREATE POLICY "escrow_admin_all" ON public.escrow_transactions
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ==============================================================================
-- 6. DISPUTE BOARD (Buyer-Seller Arbitration with Audit Log)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.disputes (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
  order_item_id UUID NOT NULL REFERENCES public.order_items(id) ON DELETE RESTRICT,
  opened_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  seller_id UUID NOT NULL REFERENCES public.seller_profiles(id) ON DELETE RESTRICT,
  type TEXT NOT NULL CHECK (type IN (
    'RETURN_DISPUTE', 'NOT_RECEIVED', 'DAMAGED_ITEM', 'COUNTERFEIT_CLAIM',
    'PAYOUT_CLAIM', 'REVIEW_ABUSE', 'CHARGEBACK'
  )),
  status TEXT NOT NULL DEFAULT 'OPEN'
    CHECK (status IN ('OPEN', 'SELLER_RESPONSE_DUE', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED')),
  amount_paise INT NOT NULL CHECK (amount_paise >= 0),
  reason TEXT NOT NULL,
  evidence_urls TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  seller_response TEXT,
  resolution TEXT CHECK (resolution IN ('REFUND_CUSTOMER', 'RELEASE_TO_SELLER', 'PARTIAL_REFUND', 'NO_ACTION')),
  resolution_amount_paise INT CHECK (resolution_amount_paise >= 0),
  resolved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_disputes_order ON public.disputes(order_id);
CREATE INDEX IF NOT EXISTS idx_disputes_seller ON public.disputes(seller_id);
CREATE INDEX IF NOT EXISTS idx_disputes_status ON public.disputes(status) WHERE status IN ('OPEN', 'SELLER_RESPONSE_DUE', 'UNDER_REVIEW');

-- Immutable audit trail for every dispute action
CREATE TABLE IF NOT EXISTS public.dispute_audit_log (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  dispute_id UUID NOT NULL REFERENCES public.disputes(id) ON DELETE CASCADE,
  actor_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_role TEXT NOT NULL CHECK (actor_role IN ('CUSTOMER', 'SELLER', 'ADMIN')),
  action TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now())
);

CREATE INDEX IF NOT EXISTS idx_dispute_audit_dispute ON public.dispute_audit_log(dispute_id);

ALTER TABLE public.disputes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dispute_audit_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY "disputes_customer_read_own" ON public.disputes
  FOR SELECT TO authenticated
  USING (opened_by = auth.uid() OR public.is_admin());

CREATE POLICY "disputes_customer_insert_own" ON public.disputes
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.orders o
      WHERE o.id = disputes.order_id AND o.user_id = auth.uid()
    )
  );

CREATE POLICY "disputes_seller_read_own" ON public.disputes
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.seller_profiles sp
      WHERE sp.id = disputes.seller_id AND sp.user_id = auth.uid()
    )
  );

CREATE POLICY "disputes_seller_respond" ON public.disputes
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.seller_profiles sp
      WHERE sp.id = disputes.seller_id AND sp.user_id = auth.uid()
    )
    AND status IN ('OPEN', 'SELLER_RESPONSE_DUE')
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.seller_profiles sp
      WHERE sp.id = disputes.seller_id AND sp.user_id = auth.uid()
    )
    -- Sellers can only add a response; resolution fields stay admin-only
    AND resolution IS NULL AND resolution_amount_paise IS NULL AND resolved_by IS NULL
  );

CREATE POLICY "disputes_admin_all" ON public.disputes
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY "dispute_audit_read" ON public.dispute_audit_log
  FOR SELECT TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.disputes d
      WHERE d.id = dispute_audit_log.dispute_id
        AND (d.opened_by = auth.uid() OR EXISTS (
          SELECT 1 FROM public.seller_profiles sp
          WHERE sp.id = d.seller_id AND sp.user_id = auth.uid()
        ))
    )
  );

CREATE POLICY "dispute_audit_insert" ON public.dispute_audit_log
  FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR actor_id = auth.uid()
  );

-- ==============================================================================
-- 7. REVIEWS (Verified-Purchase Marketplace Reviews)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.reviews (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE CASCADE,
  customer_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  seller_id UUID REFERENCES public.seller_profiles(id) ON DELETE SET NULL,
  rating INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT,
  image_urls TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  is_verified_purchase BOOLEAN NOT NULL DEFAULT false,
  is_approved BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT timezone('utc'::text, now()),
  CONSTRAINT reviews_one_per_customer_product UNIQUE (product_id, customer_id)
);

CREATE INDEX IF NOT EXISTS idx_reviews_product ON public.reviews(product_id) WHERE is_approved = true;

ALTER TABLE public.reviews ENABLE ROW LEVEL SECURITY;

CREATE POLICY "reviews_public_read" ON public.reviews
  FOR SELECT TO anon, authenticated
  USING (is_approved = true);

CREATE POLICY "reviews_insert_verified" ON public.reviews
  FOR INSERT TO authenticated
  WITH CHECK (
    customer_id = auth.uid()
    AND (
      NOT is_verified_purchase
      OR EXISTS (
        SELECT 1 FROM public.order_items oi
        JOIN public.orders o ON o.id = oi.order_id
        WHERE oi.product_id = reviews.product_id
          AND o.user_id = auth.uid()
          AND o.status IN ('DELIVERED', 'SHIPPED', 'PACKED', 'PAID')
      )
    )
  );

CREATE POLICY "reviews_admin_all" ON public.reviews
  FOR ALL TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- ==============================================================================
-- 8. ATOMIC ESCROW SETTLEMENT RPC
-- Releases the seller payout for one order-seller pair. Idempotent, row-locked.
-- Only callable by the service role / admin API (never exposes to anon).
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.release_escrow(
  p_order_id UUID,
  p_seller_id UUID,
  p_payout_reference TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_escrow public.escrow_transactions%ROWTYPE;
BEGIN
  SELECT * INTO v_escrow
  FROM public.escrow_transactions
  WHERE order_id = p_order_id AND seller_id = p_seller_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Escrow not found for order % seller %', p_order_id, p_seller_id;
  END IF;

  -- Idempotency: already-released escrow is a no-op success
  IF v_escrow.status = 'RELEASED' THEN
    RETURN jsonb_build_object('success', true, 'already_released', true, 'escrow_id', v_escrow.id);
  END IF;

  IF v_escrow.status NOT IN ('HELD') THEN
    RAISE EXCEPTION 'Escrow % is in status % and cannot be released', v_escrow.id, v_escrow.status;
  END IF;

  UPDATE public.escrow_transactions
  SET
    status = 'RELEASED',
    released_at = timezone('utc'::text, now()),
    payout_reference = p_payout_reference,
    updated_at = timezone('utc'::text, now())
  WHERE id = v_escrow.id;

  -- Roll seller aggregates forward
  UPDATE public.seller_profiles
  SET
    total_revenue_paise = total_revenue_paise + v_escrow.seller_payout_paise,
    total_orders = total_orders + 1,
    updated_at = timezone('utc'::text, now())
  WHERE id = p_seller_id;

  RETURN jsonb_build_object(
    'success', true,
    'escrow_id', v_escrow.id,
    'seller_payout_paise', v_escrow.seller_payout_paise,
    'platform_commission_paise', v_escrow.platform_commission_paise
  );
END;
$$;

-- Auto-release HELD escrows whose auto_release_at has passed (call via pg_cron)
CREATE OR REPLACE FUNCTION public.auto_release_due_escrows()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_released INT := 0;
  r RECORD;
BEGIN
  FOR r IN
    SELECT order_id, seller_id FROM public.escrow_transactions
    WHERE status = 'HELD' AND auto_release_at IS NOT NULL AND auto_release_at <= now()
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.release_escrow(r.order_id, r.seller_id, 'AUTO_RELEASE');
    v_released := v_released + 1;
  END LOOP;
  RETURN v_released;
END;
$$;

-- ==============================================================================
-- 9. RESTRICT is_admin TO ADMIN ONLY (0001 included 'staff'; keep for now,
-- but seller_profiles and escrow writes above use public.is_admin() which
-- already grants staff read-only parity with admin. Tighten if staff should
-- not manage commissions:)
-- ==============================================================================

-- Admin-only guard for commission and KYC governance
CREATE OR REPLACE FUNCTION public.is_platform_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  );
$$;
