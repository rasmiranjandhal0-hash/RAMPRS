import express, { Request, Response } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { env } from './config/env.js';
import { checkoutRouter } from './routes/checkout.js';
import { webhooksRouter } from './routes/webhooks.js';
import { rmaRouter } from './routes/rma.js';
import { adminRouter } from './routes/admin.js';
import { marketplaceRouter } from './routes/marketplace.js';
import { authRouter } from './routes/auth.js';
import { aiRouter } from './routes/ai.js';
import { adminQuorumRouter } from './routes/adminQuorum.js';
import { enforceSessionLock } from './middleware/auth.js';
import { enforceAdminPerimeter } from './middleware/adminPerimeter.js';

const app: express.Express = express();

// OWASP Security Headers (CSP + HSTS + Frameguard)
app.use(
  helmet({
    hsts: {
      maxAge: 31536000,
      includeSubDomains: true,
      preload: true,
    },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", 'https://checkout.razorpay.com'],
        connectSrc: ["'self'", env.FRONTEND_URL, env.SUPABASE_URL, 'https://api.razorpay.com'],
        imgSrc: ["'self'", 'data:', 'https:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
      },
    },
  })
);

// Cross-Origin Resource Sharing
app.use(
  cors({
    origin: [env.FRONTEND_URL, 'http://localhost:3000', 'http://localhost:19006'],
    credentials: true,
  })
);

app.use(cookieParser());

// Rate limiters for Zero-Trust Auth, Admin Quorum & AI Fox endpoints
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
});

const aiLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

// 1. Raw body parser specifically for webhooks
app.use('/api/webhooks', express.raw({ type: 'application/json' }), webhooksRouter);

// 2. JSON parser for all standard API routes
app.use(express.json());

// 3. Global Idle Lock-Screen Guard (returns HTTP 423 Locked when Redis session is LOCKED)
app.use(enforceSessionLock);

// 4. Health Check for Render keep-alive & monitoring
app.get('/health', (_req: Request, res: Response) => {
  res.status(200).json({
    status: 'healthy',
    service: 'RAMPRS Commerce API',
    uptimeSeconds: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// 5. API Routes
app.use('/api/auth', authLimiter, authRouter);
app.use('/api/ai', aiLimiter, aiRouter);
app.use('/api/checkout', checkoutRouter);
app.use('/api/rma', rmaRouter);
app.use('/api/admin/quorum', authLimiter, adminQuorumRouter);
app.use('/api/admin', enforceAdminPerimeter, adminRouter);
app.use('/api/marketplace', marketplaceRouter);

// 5. 404 Handler
app.use((_req: Request, res: Response) => {
  res.status(404).json({ error: 'Endpoint not found' });
});

// Start Server
if (process.env.NODE_ENV !== 'test') {
  app.listen(env.PORT, () => {
    console.log(`🚀 RAMPRS API server running on port ${env.PORT} in ${env.NODE_ENV} mode`);
    console.log(`📡 Render Keep-alive health check at http://localhost:${env.PORT}/health`);
  });
}

export default app;
