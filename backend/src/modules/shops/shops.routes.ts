import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../../db/database.js';
import { AppError } from '../../middleware/errorHandler.js';
import type { NotificationService } from '../notifications/notification.service.js';
import { recordAuditLog } from '../../utils/audit.js';

const updateStatusSchema = z.object({
  operationalStatus: z.enum(['accepting', 'paused', 'closed']),
  openingHoursText: z.string().trim().min(3).max(120).optional(),
  allowOrdersWhenClosed: z.boolean().optional(),
});

const toggleServiceSchema = z.object({
  isAvailable: z.boolean(),
  unavailableReason: z.string().trim().max(150).nullable().optional(),
});

const createServiceSchema = z.object({
  category: z.enum(['color_mode', 'print_sides', 'paper_size', 'binding', 'special']),
  optionKey: z.string().trim().min(1).max(40).regex(/^[a-zA-Z0-9_-]+$/),
  displayName: z.string().trim().min(2).max(60),
});

const updatePricingSchema = z.object({
  unitPricePaise: z.number().int().min(0).max(500000),
  description: z.string().trim().min(2).max(160).optional(),
});

const announcementSchema = z.object({
  title: z.string().trim().min(2).max(100),
  message: z.string().trim().min(3).max(500),
  severity: z.enum(['info', 'warning', 'critical']).default('info'),
});

export function createShopsRouter(
  db: DbClient,
  notifications: NotificationService,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): { publicShopsRouter: Router; shopkeeperControlRouter: Router } {
  const publicShopsRouter = Router();

  publicShopsRouter.get('/', requireAuth, async (_req, res, next) => {
    try {
      const shops = await db.queryAll(`
        SELECT s.*, c.code AS campus_code, c.name AS campus_name,
               (SELECT COUNT(*) FROM orders o WHERE o.shop_id = s.id AND o.status IN ('paid_queued', 'printing')) AS active_queue_orders,
               (SELECT COALESCE(SUM(COALESCE(f.verified_pages_or_slides, f.detected_pages_or_slides, 1) * pc.copies), 0)
                FROM orders o
                JOIN order_files f ON f.order_id = o.id
                JOIN print_configurations pc ON pc.order_file_id = f.id
                WHERE o.shop_id = s.id AND o.status IN ('paid_queued', 'printing')) AS active_queue_pages
        FROM shops s
        JOIN campuses c ON c.id = s.campus_id
        WHERE s.is_active = 1
        ORDER BY s.id ASC
      `);

      res.json({ shops });
    } catch (err) {
      next(err);
    }
  });

  publicShopsRouter.get('/:shopId/catalog', requireAuth, async (req, res, next) => {
    try {
      const shopId = Number(req.params.shopId);
      const shop = await db.queryOne(
        `
        SELECT s.*, c.code AS campus_code, c.name AS campus_name,
               (SELECT COUNT(*) FROM orders o WHERE o.shop_id = s.id AND o.status IN ('paid_queued', 'printing')) AS active_queue_orders,
               (SELECT COALESCE(SUM(COALESCE(f.verified_pages_or_slides, f.detected_pages_or_slides, 1) * pc.copies), 0)
                FROM orders o
                JOIN order_files f ON f.order_id = o.id
                JOIN print_configurations pc ON pc.order_file_id = f.id
                WHERE o.shop_id = s.id AND o.status IN ('paid_queued', 'printing')) AS active_queue_pages
        FROM shops s
        JOIN campuses c ON c.id = s.campus_id
        WHERE s.id = ? AND s.is_active = 1
      `,
        [shopId]
      );

      if (!shop) {
        throw new AppError(404, 'Shop not found');
      }

      const services = await db.queryAll(
        `
        SELECT id, category, option_key, display_name, is_available, unavailable_reason, updated_at
        FROM shop_services
        WHERE shop_id = ?
        ORDER BY id ASC
      `,
        [shopId]
      );

      const pricingRules = await db.queryAll<Record<string, unknown>>(
        `
        SELECT id, rule_type, color_mode, print_sides, paper_size, binding_type, special_key,
               unit_price_paise, is_placeholder, description, updated_at
        FROM pricing_rules
        WHERE shop_id = ?
        ORDER BY id ASC
      `,
        [shopId]
      );

      const announcements = await db.queryAll(
        `
        SELECT id, title, message, severity, created_at
        FROM announcements
        WHERE shop_id = ? AND is_active = 1 AND (expires_at IS NULL OR expires_at > datetime('now'))
        ORDER BY id DESC
      `,
        [shopId]
      );

      const hasPlaceholderRates = pricingRules.some((r) => Number(r.is_placeholder) === 1);

      res.json({
        shop,
        services,
        pricingRules,
        announcements,
        hasPlaceholderRates,
      });
    } catch (err) {
      next(err);
    }
  });

  // Shopkeeper controls
  const shopkeeperControlRouter = Router();
  shopkeeperControlRouter.use(requireAuth, requireRole('shopkeeper'));

  shopkeeperControlRouter.put('/status', async (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const data = updateStatusSchema.parse(req.body);

      await db.execute(
        `
        UPDATE shops
        SET operational_status = ?,
            opening_hours_text = COALESCE(?, opening_hours_text),
            allow_orders_when_closed = COALESCE(?, allow_orders_when_closed),
            updated_at = datetime('now')
        WHERE id = ?
      `,
        [
          data.operationalStatus,
          data.openingHoursText ?? null,
          data.allowOrdersWhenClosed === undefined ? null : data.allowOrdersWhenClosed ? 1 : 0,
          shopId,
        ]
      );

      await recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'shopkeeper',
        action: 'SHOP_STATUS_UPDATED',
        targetType: 'shop',
        targetId: shopId,
        metadata: data,
      });

      notifications.emitToAllStudentsOnShop('shop_updated', { shopId, operationalStatus: data.operationalStatus });
      const shop = await db.queryOne('SELECT * FROM shops WHERE id = ?', [shopId]);
      res.json({ shop });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.put('/services/:serviceId', async (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const serviceId = Number(req.params.serviceId);
      const data = toggleServiceSchema.parse(req.body);

      const existing = await db.queryOne('SELECT id FROM shop_services WHERE id = ? AND shop_id = ?', [
        serviceId,
        shopId,
      ]);
      if (!existing) {
        throw new AppError(404, 'Service item not found for your shop');
      }

      await db.execute(
        `
        UPDATE shop_services
        SET is_available = ?,
            unavailable_reason = ?,
            updated_by_user_id = ?,
            updated_at = datetime('now')
        WHERE id = ? AND shop_id = ?
      `,
        [
          data.isAvailable ? 1 : 0,
          data.isAvailable ? null : data.unavailableReason ?? 'Temporarily unavailable at counter',
          req.user!.id,
          serviceId,
          shopId,
        ]
      );

      await recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'shopkeeper',
        action: 'SHOP_SERVICE_TOGGLED',
        targetType: 'shop_service',
        targetId: serviceId,
        metadata: data,
      });

      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      const updated = await db.queryOne('SELECT * FROM shop_services WHERE id = ?', [serviceId]);
      res.json({ service: updated });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.post('/services', async (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const data = createServiceSchema.parse(req.body);
      const insertedId = await db.insert(
        `
        INSERT INTO shop_services (shop_id, category, option_key, display_name, is_available, updated_by_user_id)
        VALUES (?, ?, ?, ?, 1, ?)
      `,
        [shopId, data.category, data.optionKey, data.displayName, req.user!.id]
      );

      const created = await db.queryOne('SELECT * FROM shop_services WHERE id = ?', [insertedId]);
      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      res.status(201).json({ service: created });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.put('/pricing/:ruleId', async (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const ruleId = Number(req.params.ruleId);
      const data = updatePricingSchema.parse(req.body);

      const existing = await db.queryOne('SELECT id FROM pricing_rules WHERE id = ? AND shop_id = ?', [
        ruleId,
        shopId,
      ]);
      if (!existing) {
        throw new AppError(404, 'Pricing rule not found for your shop');
      }

      await db.execute(
        `
        UPDATE pricing_rules
        SET unit_price_paise = ?,
            description = COALESCE(?, description),
            is_placeholder = 0,
            updated_by_user_id = ?,
            updated_at = datetime('now')
        WHERE id = ? AND shop_id = ?
      `,
        [data.unitPricePaise, data.description ?? null, req.user!.id, ruleId, shopId]
      );

      await recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'shopkeeper',
        action: 'SHOP_PRICING_UPDATED',
        targetType: 'pricing_rule',
        targetId: ruleId,
        metadata: data,
      });

      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      const updated = await db.queryOne('SELECT * FROM pricing_rules WHERE id = ?', [ruleId]);
      res.json({ pricingRule: updated });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.post('/announcements', async (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const data = announcementSchema.parse(req.body);
      const annId = await db.insert(
        `
        INSERT INTO announcements (shop_id, title, message, severity, is_active, created_by_user_id)
        VALUES (?, ?, ?, ?, 1, ?)
      `,
        [shopId, data.title, data.message, data.severity, req.user!.id]
      );

      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      const created = await db.queryOne(
        'SELECT id, title, message, severity, created_at FROM announcements WHERE id = ?',
        [annId]
      );
      res.status(201).json({ announcement: created });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.delete('/announcements/:id', async (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      await db.execute('UPDATE announcements SET is_active = 0 WHERE id = ? AND shop_id = ?', [
        Number(req.params.id),
        shopId,
      ]);
      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      res.json({ removed: true });
    } catch (err) {
      next(err);
    }
  });

  return { publicShopsRouter, shopkeeperControlRouter };
}
