import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import type { DbClient } from './db/database.js';
import type { EnvConfig } from './config/env.js';
import type { StorageProvider } from './storage/storageProvider.js';
import { createAuthMiddleware } from './middleware/auth.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { NotificationService } from './modules/notifications/notification.service.js';
import { createNotificationRouter } from './modules/notifications/notification.routes.js';
import { createUploadsRouter } from './modules/uploads/uploads.routes.js';
import { createShopsRouter } from './modules/shops/shops.routes.js';
import { createOrdersRouter } from './modules/orders/orders.routes.js';
import { createPaymentsRouter } from './modules/payments/payments.routes.js';
import { createAdminRouter } from './modules/admin/admin.routes.js';

export interface AppContext {
  app: express.Express;
  notifications: NotificationService;
}

export function createApp(db: DbClient, env: EnvConfig, storageProvider: StorageProvider): AppContext {
  const app = express();

  // Required behind reverse proxies (Render, Railway, Fly, Cloudflare) for accurate rate-limiting IP
  app.set('trust proxy', 1);

  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    })
  );

  const allowedOrigins = env.frontendOrigin
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  if (process.env.RAILWAY_PUBLIC_DOMAIN) {
    allowedOrigins.push(`https://${process.env.RAILWAY_PUBLIC_DOMAIN.trim()}`);
  }

  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true);
        const normalized = origin.replace(/\/+$/, '');
        if (allowedOrigins.includes('*') || allowedOrigins.includes(normalized)) {
          return cb(null, true);
        }
        return cb(new Error('Not allowed by CORS policy'));
      },
      credentials: true,
    })
  );

  app.use(
    express.json({
      limit: '2mb',
      verify: (req, _res, buf) => {
        (req as unknown as { rawBody?: string }).rawBody = buf.toString('utf8');
      },
    })
  );

  if (env.nodeEnv !== 'test') {
    app.use(
      '/api/auth/login',
      rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 40,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Too many login attempts. Please wait a few minutes.' },
      })
    );
    app.use(
      '/api/uploads',
      rateLimit({
        windowMs: 5 * 60 * 1000,
        max: 100,
        standardHeaders: true,
        legacyHeaders: false,
        message: { error: 'Upload rate limit reached temporarily. Please wait a moment.' },
      })
    );
  }

  const { requireAuth, requireRole } = createAuthMiddleware(db, env);
  const notifications = new NotificationService(db, env);

  app.get('/api/health', async (_req, res) => {
    try {
      const check = await db.queryOne<{ ok: number }>('SELECT 1 as ok');
      res.json({
        status: Number(check?.ok) === 1 ? 'ok' : 'degraded',
        paymentGatewayMode: env.paymentGateway,
        environment: env.nodeEnv,
        databaseDialect: db.dialect,
        storageKind: storageProvider.kind,
        demoAccountsEnabled: env.seedDemoAccounts && env.nodeEnv !== 'production',
      });
    } catch {
      res.status(503).json({ status: 'unavailable' });
    }
  });

  app.use('/api/auth', createAuthRouter(db, env, requireAuth));
  app.use('/api/notifications', createNotificationRouter(db, notifications, requireAuth));
  app.use('/api/events', createNotificationRouter(db, notifications, requireAuth));

  const { uploadsRouter, filesRouter } = createUploadsRouter(
    db,
    env,
    storageProvider,
    requireAuth,
    requireRole
  );
  app.use('/api/uploads', uploadsRouter);
  app.use('/api/files', filesRouter);

  const { publicShopsRouter, shopkeeperControlRouter } = createShopsRouter(
    db,
    notifications,
    requireAuth,
    requireRole
  );
  app.use('/api/shops', publicShopsRouter);
  app.use('/api/shopkeeper/shop', shopkeeperControlRouter);

  const { studentOrdersRouter, shopkeeperOrdersRouter } = createOrdersRouter(
    db,
    storageProvider,
    notifications,
    requireAuth,
    requireRole
  );
  app.use('/api/orders', studentOrdersRouter);
  app.use('/api/shopkeeper/orders', shopkeeperOrdersRouter);

  app.use('/api/payments', createPaymentsRouter(db, env, notifications, requireAuth, requireRole));

  const { adminRouter, complaintsRouter } = createAdminRouter(db, notifications, requireAuth, requireRole);
  app.use('/api/admin', adminRouter);
  app.use('/api/complaints', complaintsRouter);

  const frontendDist = path.resolve(process.cwd(), '../frontend/dist');
  if (env.nodeEnv === 'production' && fs.existsSync(frontendDist)) {
    console.log(`Serving production frontend bundle from ${frontendDist}`);
    app.use(express.static(frontendDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api')) return next();
      res.sendFile(path.join(frontendDist, 'index.html'));
    });
  } else if (env.nodeEnv === 'production') {
    console.warn(`Production frontend bundle not found at ${frontendDist}`);
  }

  app.use('/api', notFoundHandler);
  app.use(errorHandler);

  return { app, notifications };
}
