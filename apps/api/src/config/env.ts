import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(4000),
  FRONTEND_URL: z.string().default('http://localhost:3000'),

  // Supabase
  SUPABASE_URL: z.string().url('SUPABASE_URL must be a valid URL'),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(10, 'SUPABASE_SERVICE_ROLE_KEY is required on server'),

  // Payment Gateway
  PAYMENT_GATEWAY_PROVIDER: z.enum(['razorpay', 'stripe']).default('razorpay'),
  RAZORPAY_KEY_ID: z.string().default('rzp_test_dummy_id'),
  RAZORPAY_KEY_SECRET: z.string().default('dummy_secret_key_minimum_length'),
  PAYMENT_WEBHOOK_SECRET: z.string().default('dummy_webhook_secret'),

  // Resend
  RESEND_API_KEY: z.string().default('re_dummy_resend_api_key'),
  RESEND_FROM_EMAIL: z.string().default('RAMPRS Orders <orders@ramprs.com>'),

  // CTO Blueprint: Redis, KMS/AES, JWT, AI Fox & Admin Perimeter
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  KMS_ENCRYPTION_KEY_HEX: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'KMS_ENCRYPTION_KEY_HEX must be 64 hex chars (32 bytes)')
    .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
  JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters').default('ramprs_dev_jwt_secret_key_minimum_32_bytes_long'),
  LLM_API_KEY: z.string().default(''),
  LLM_API_URL: z.string().default('https://api.openai.com/v1/chat/completions'),
  LLM_MODEL: z.string().default('gpt-4o-mini'),
  GEMINI_API_KEY: z.string().default(''),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
  ELEVENLABS_API_KEY: z.string().default(''),
  ELEVENLABS_VOICE_ID: z.string().default('pNInz6obpgDQGcFmaJgB'),
  N8N_WEBHOOK_URL: z.string().default('http://localhost:5678/webhook/ramprs-email-otp'),
  ADMIN_IP_ALLOWLIST: z.string().default(''),
});

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  console.error('❌ Invalid Server Environment Variables:', JSON.stringify(parsed.error.format(), null, 2));
  // In development, provide safe fallbacks if missing, but alert clearly
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Invalid environment configuration for production.');
  }
}

export const env = parsed.success
  ? parsed.data
  : {
      NODE_ENV: (process.env.NODE_ENV as 'development' | 'production' | 'test') || 'development',
      PORT: Number(process.env.PORT) || 4000,
      FRONTEND_URL: process.env.FRONTEND_URL || 'http://localhost:3000',
      SUPABASE_URL: process.env.SUPABASE_URL || 'https://example-project.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy_service_role_key_for_build',
      PAYMENT_GATEWAY_PROVIDER: 'razorpay' as const,
      RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID || 'rzp_test_placeholder',
      RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET || 'dummy_razorpay_secret',
      PAYMENT_WEBHOOK_SECRET: process.env.PAYMENT_WEBHOOK_SECRET || 'dummy_webhook_secret',
      RESEND_API_KEY: process.env.RESEND_API_KEY || 're_placeholder',
      RESEND_FROM_EMAIL: process.env.RESEND_FROM_EMAIL || 'RAMPRS Orders <orders@ramprs.com>',
      REDIS_URL: process.env.REDIS_URL || 'redis://127.0.0.1:6379',
      KMS_ENCRYPTION_KEY_HEX:
        process.env.KMS_ENCRYPTION_KEY_HEX ||
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      JWT_SECRET: process.env.JWT_SECRET || 'ramprs_dev_jwt_secret_key_minimum_32_bytes_long',
      LLM_API_KEY: process.env.LLM_API_KEY || '',
      LLM_API_URL: process.env.LLM_API_URL || 'https://api.openai.com/v1/chat/completions',
      LLM_MODEL: process.env.LLM_MODEL || 'gpt-4o-mini',
      GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
      GEMINI_MODEL: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
      ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY || '',
      ELEVENLABS_VOICE_ID: process.env.ELEVENLABS_VOICE_ID || 'pNInz6obpgDQGcFmaJgB',
      N8N_WEBHOOK_URL: process.env.N8N_WEBHOOK_URL || 'http://localhost:5678/webhook/ramprs-email-otp',
      ADMIN_IP_ALLOWLIST: process.env.ADMIN_IP_ALLOWLIST || '',
    };

