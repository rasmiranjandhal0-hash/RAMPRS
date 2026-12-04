import { Router, Response } from 'express';
import {
  UpsertCommissionRuleSchema,
  SellerItemStatusUpdateSchema,
  calculateSplitPaymentLine,
  calculateSellerGroupSplit,
  SellerProfile,
} from '@ramprs/shared';
import { supabaseAdmin } from '../lib/supabaseAdmin.js';
import {
  requireAdmin,
  requireSeller,
  requireRole,
  AuthenticatedRequest,
} from '../middleware/auth.js';

export const marketplaceRouter: Router = Router();

const DEFAULT_COMMISSION_PERCENT = 8;
const DEFAULT_GATEWAY_FEE_PERCENT = 2;

interface CommissionRuleRow {
  category_id: string;
  commission_rate_percent: number | string;
  fixed_closing_fee_paise: number;
  logistics_margin_paise: number;
}

async function loadCommissionRules(): Promise<Map<string, CommissionRuleRow>> {
  const { data, error } = await supabaseAdmin
    .from('commission_rules')
    .select('category_id, commission_rate_percent, fixed_closing_fee_paise, logistics_margin_paise')
    .eq('is_active', true);

  if (error) throw new Error(`Failed to load commission rules: ${error.message}`);
  return new Map((data as CommissionRuleRow[]).map((r) => [r.category_id, r]));
}

async function loadSellerProfiles(): Promise<Map<string, SellerProfile>> {
  const { data, error } = await supabaseAdmin
    .from('seller_profiles')
    .select('*');

  if (error) throw new Error(`Failed to load seller profiles: ${error.message}`);
  return new Map((data as SellerProfile[]).map((s) => [s.id, s]));
}

// ==============================================================================
// SPLIT-PAYMENT CALCULATION ENGINE
// Given order items (with seller + category attached), compute per-seller
// escrow rows: Item Price - Commission - Gateway Fees - Logistics = Seller Payout
// ==============================================================================

export async function computeOrderEscrowSplits(orderId: string): Promise<void> {
  const { data: items, error } = await supabaseAdmin
    .from('order_items')
    .select(
      `
      id,
      seller_id,
      total_price_paise,
      product:products(category_id)
    `
    )
    .eq('order_id', orderId);

  if (error || !items) throw new Error(`Failed to load order items for escrow: ${error?.message}`);

  const [rules, sellers] = await Promise.all([loadCommissionRules(), loadSellerProfiles()]);

  const enriched = items.map((item: Record<string, unknown>) => {
    const product = item.product as { category_id: string } | { category_id: string }[] | null;
    const category = Array.isArray(product) ? product[0] : product;
    return {
      seller_id: item.seller_id as string,
      line_total_paise: item.total_price_paise as number,
      category_id: category?.category_id as string,
    };
  });

  const sellerIds = [...new Set(enriched.map((e) => e.seller_id).filter(Boolean))];
  const groupSplits: Array<ReturnType<typeof calculateSellerGroupSplit>> = [];

  for (const sellerId of sellerIds) {
    const seller = sellers.get(sellerId);
    const lineInputs = enriched
      .filter((e) => e.seller_id === sellerId)
      .map((e) => {
        const rule = rules.get(e.category_id);
        return {
          seller_id: sellerId,
          result: calculateSplitPaymentLine({
            line_total_paise: e.line_total_paise,
            rule: {
              commission_rate_percent: rule ? Number(rule.commission_rate_percent) : DEFAULT_COMMISSION_PERCENT,
              fixed_closing_fee_paise: rule?.fixed_closing_fee_paise ?? 0,
              logistics_margin_paise: rule?.logistics_margin_paise ?? 0,
            },
            seller: { commission_rate_override: seller?.commission_rate_override ?? null },
            gatewayFeePercent: DEFAULT_GATEWAY_FEE_PERCENT,
          }),
        };
      });

    groupSplits.push(calculateSellerGroupSplit(sellerId, lineInputs));
  }

  const AUTO_RELEASE_DAYS = 7;
  const rows = groupSplits.map((g) => ({
    order_id: orderId,
    seller_id: g.seller_id,
    total_amount_paise: g.total_amount_paise,
    platform_commission_paise: g.platform_commission_paise,
    gateway_fee_paise: g.gateway_fee_paise,
    logistics_deduction_paise: g.logistics_deduction_paise,
    seller_payout_paise: g.seller_payout_paise,
    status: 'HELD' as const,
    auto_release_at: new Date(Date.now() + AUTO_RELEASE_DAYS * 24 * 60 * 60 * 1000).toISOString(),
  }));

  const { error: escrowErr } = await supabaseAdmin
    .from('escrow_transactions')
    .upsert(rows, { onConflict: 'order_id,seller_id' });

  if (escrowErr) throw new Error(`Failed to create escrow rows: ${escrowErr.message}`);
}

// ==============================================================================
// SELLER CENTRAL: FULFILLMENT (scoped strictly to the calling tenant)
// ==============================================================================

// GET /api/marketplace/seller/orders — incoming order triage for this seller
marketplaceRouter.get('/seller/orders', requireSeller, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin
      .from('order_items')
      .select(
        `
        id,
        order_id,
        item_status,
        quantity,
        unit_price_paise,
        total_price_paise,
        title_snapshot,
        sku_snapshot,
        size_snapshot,
        color_snapshot,
        created_at,
        order:orders(order_number, status, shipping_address, created_at)
      `
      )
      .eq('seller_id', req.sellerProfileId)
      .order('created_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: 'Failed to load seller orders' });
      return;
    }

    res.json({ items: data });
  } catch (err) {
    console.error('seller/orders error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /api/marketplace/seller/order-items/:itemId/status — pack/ship/out-for-delivery
marketplaceRouter.patch(
  '/seller/order-items/:itemId/status',
  requireSeller,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const parse = SellerItemStatusUpdateSchema.safeParse(req.body);
      if (!parse.success) {
        res.status(400).json({ error: 'Validation failed', details: parse.error.format() });
        return;
      }

      // Ownership check: the item must belong to THIS seller's tenant
      const { data: item, error: itemErr } = await supabaseAdmin
        .from('order_items')
        .select('id, seller_id, item_status')
        .eq('id', req.params.itemId)
        .single();

      if (itemErr || !item) {
        res.status(404).json({ error: 'Order item not found' });
        return;
      }

      if (item.seller_id !== req.sellerProfileId) {
        res.status(403).json({ error: 'Forbidden: This order item belongs to another seller' });
        return;
      }

      const allowed: Record<string, string[]> = {
        PAID: ['PACKED', 'CANCELLED'],
        PACKED: ['SHIPPED', 'CANCELLED'],
        SHIPPED: ['OUT_FOR_DELIVERY'],
        OUT_FOR_DELIVERY: ['DELIVERED'],
      };
      const permitted = allowed[item.item_status] ?? [];
      if (!permitted.includes(parse.data.item_status)) {
        res.status(409).json({
          error: `Cannot transition from ${item.item_status} to ${parse.data.item_status}`,
          allowed_transitions: permitted,
        });
        return;
      }

      const { error: updateErr } = await supabaseAdmin
        .from('order_items')
        .update({
          item_status: parse.data.item_status,
          ...(parse.data.courier_name ? { courier_name: parse.data.courier_name } : {}),
        })
        .eq('id', req.params.itemId);

      if (updateErr) {
        res.status(500).json({ error: 'Failed to update item status' });
        return;
      }

      res.json({ success: true, item_status: parse.data.item_status });
    } catch (err) {
      console.error('seller item status error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// GET /api/marketplace/seller/escrow — settlement ledger for this seller
marketplaceRouter.get('/seller/escrow', requireSeller, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin
      .from('escrow_transactions')
      .select('*')
      .eq('seller_id', req.sellerProfileId)
      .order('created_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: 'Failed to load escrow ledger' });
      return;
    }

    res.json({ escrow: data });
  } catch (err) {
    console.error('seller escrow error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ==============================================================================
// SUPER ADMIN: COMMISSION & FEE MATRIX
// ==============================================================================

// GET /api/marketplace/admin/commission-rules
marketplaceRouter.get('/admin/commission-rules', requireAdmin, async (_req, res: Response): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin
      .from('commission_rules')
      .select('*, category:categories(name, slug)');

    if (error) {
      res.status(500).json({ error: 'Failed to load commission rules' });
      return;
    }

    res.json({ rules: data });
  } catch (err) {
    console.error('admin commission-rules error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PUT /api/marketplace/admin/commission-rules — upsert the category matrix
marketplaceRouter.put('/admin/commission-rules', requireAdmin, async (req: AuthenticatedRequest, res: Response): Promise<void> => {
  try {
    const parse = UpsertCommissionRuleSchema.safeParse(req.body);
    if (!parse.success) {
      res.status(400).json({ error: 'Validation failed', details: parse.error.format() });
      return;
    }

    const { data, error } = await supabaseAdmin
      .from('commission_rules')
      .upsert(
        {
          category_id: parse.data.category_id,
          commission_rate_percent: parse.data.commission_rate_percent,
          fixed_closing_fee_paise: parse.data.fixed_closing_fee_paise,
          logistics_margin_paise: parse.data.logistics_margin_paise,
          updated_by: req.user?.id,
        },
        { onConflict: 'category_id' }
      )
      .select('*')
      .single();

    if (error) {
      res.status(500).json({ error: 'Failed to upsert commission rule' });
      return;
    }

    res.json({ rule: data });
  } catch (err) {
    console.error('admin upsert commission rule error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /api/marketplace/admin/sellers — KYC vetting queue + vendor management
marketplaceRouter.get('/admin/sellers', requireAdmin, async (_req, res: Response): Promise<void> => {
  try {
    const { data, error } = await supabaseAdmin
      .from('seller_profiles')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      res.status(500).json({ error: 'Failed to load sellers' });
      return;
    }

    res.json({ sellers: data });
  } catch (err) {
    console.error('admin sellers error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// PATCH /api/marketplace/admin/sellers/:sellerId/kyc — approve/reject/suspend
marketplaceRouter.patch(
  '/admin/sellers/:sellerId/kyc',
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const kyc_status = req.body?.kyc_status;
      if (!['PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'SUSPENDED'].includes(kyc_status)) {
        res.status(400).json({ error: 'Invalid kyc_status' });
        return;
      }

      const { data, error } = await supabaseAdmin
        .from('seller_profiles')
        .update({ kyc_status, updated_at: new Date().toISOString() })
        .eq('id', req.params.sellerId)
        .select('*')
        .single();

      if (error) {
        res.status(500).json({ error: 'Failed to update seller KYC status' });
        return;
      }

      res.json({ seller: data });
    } catch (err) {
      console.error('admin kyc error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// POST /api/marketplace/admin/escrow/:escrowId/release — manual payout release
marketplaceRouter.post(
  '/admin/escrow/:escrowId/release',
  requireAdmin,
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { data: escrow, error } = await supabaseAdmin
        .from('escrow_transactions')
        .select('order_id, seller_id, status')
        .eq('id', req.params.escrowId)
        .single();

      if (error || !escrow) {
        res.status(404).json({ error: 'Escrow transaction not found' });
        return;
      }

      const { data: result, error: rpcErr } = await supabaseAdmin.rpc('release_escrow', {
        p_order_id: escrow.order_id,
        p_seller_id: escrow.seller_id,
        p_payout_reference: req.body?.payout_reference ?? `MANUAL-${Date.now()}`,
      });

      if (rpcErr) {
        res.status(409).json({ error: rpcErr.message });
        return;
      }

      res.json(result);
    } catch (err) {
      console.error('admin escrow release error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);

// ==============================================================================
// CUSTOMER PORTAL: disputes (customers may only open and view their own)
// ==============================================================================

// GET /api/marketplace/my/escrow/:orderId — customer-visible split transparency
marketplaceRouter.get(
  '/my/orders/:orderId/splits',
  requireRole('customer', 'seller', 'admin', 'staff'),
  async (req: AuthenticatedRequest, res: Response): Promise<void> => {
    try {
      const { data: order, error: orderErr } = await supabaseAdmin
        .from('orders')
        .select('id, user_id')
        .eq('id', req.params.orderId)
        .single();

      if (orderErr || !order) {
        res.status(404).json({ error: 'Order not found' });
        return;
      }

      if (order.user_id !== req.user?.id) {
        res.status(403).json({ error: 'Forbidden: Not your order' });
        return;
      }

      const { data: escrow, error: escrowErr } = await supabaseAdmin
        .from('escrow_transactions')
        .select('seller_id, total_amount_paise, platform_commission_paise, seller_payout_paise, status')
        .eq('order_id', order.id);

      if (escrowErr) {
        res.status(500).json({ error: 'Failed to load splits' });
        return;
      }

      res.json({ splits: escrow });
    } catch (err) {
      console.error('my splits error:', err);
      res.status(500).json({ error: 'Internal server error' });
    }
  }
);
