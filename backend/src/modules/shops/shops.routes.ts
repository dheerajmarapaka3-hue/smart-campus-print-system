import { Router } from 'express';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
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
  db: DatabaseSync,
  notifications: NotificationService,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): { publicShopsRouter: Router; shopkeeperControlRouter: Router } {
  const publicShopsRouter = Router();

  publicShopsRouter.get('/', requireAuth, (_req, res) => {
    const shops = db
      .prepare(`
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
      `)
      .all();

    res.json({ shops });
  });

  publicShopsRouter.get('/:shopId/catalog', requireAuth, (req, res, next) => {
    try {
      const shopId = Number(req.params.shopId);
      const shop = db
        .prepare(`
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
        `)
        .get(shopId);

      if (!shop) {
        throw new AppError(404, 'Shop not found');
      }

      const services = db
        .prepare(`
          SELECT id, category, option_key, display_name, is_available, unavailable_reason, updated_at
          FROM shop_services
          WHERE shop_id = ?
          ORDER BY id ASC
        `)
        .all(shopId);

      const pricingRules = db
        .prepare(`
          SELECT id, rule_type, color_mode, print_sides, paper_size, binding_type, special_key,
                 unit_price_paise, is_placeholder, description, updated_at
          FROM pricing_rules
          WHERE shop_id = ?
          ORDER BY id ASC
        `)
        .all(shopId) as Array<Record<string, unknown>>;

      const announcements = db
        .prepare(`
          SELECT id, title, message, severity, created_at
          FROM announcements
          WHERE shop_id = ? AND is_active = 1 AND (expires_at IS NULL OR expires_at > datetime('now'))
          ORDER BY id DESC
        `)
        .all(shopId);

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

  shopkeeperControlRouter.put('/status', (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const data = updateStatusSchema.parse(req.body);

      db.prepare(`
        UPDATE shops
        SET operational_status = ?,
            opening_hours_text = COALESCE(?, opening_hours_text),
            allow_orders_when_closed = COALESCE(?, allow_orders_when_closed),
            updated_at = datetime('now')
        WHERE id = ?
      `).run(
        data.operationalStatus,
        data.openingHoursText ?? null,
        data.allowOrdersWhenClosed === undefined ? null : data.allowOrdersWhenClosed ? 1 : 0,
        shopId
      );

      recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'shopkeeper',
        action: 'SHOP_STATUS_UPDATED',
        targetType: 'shop',
        targetId: shopId,
        metadata: data,
      });

      notifications.emitToAllStudentsOnShop('shop_updated', { shopId, operationalStatus: data.operationalStatus });
      const shop = db.prepare('SELECT * FROM shops WHERE id = ?').get(shopId);
      res.json({ shop });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.put('/services/:serviceId', (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const serviceId = Number(req.params.serviceId);
      const data = toggleServiceSchema.parse(req.body);

      const existing = db
        .prepare('SELECT id FROM shop_services WHERE id = ? AND shop_id = ?')
        .get(serviceId, shopId);
      if (!existing) {
        throw new AppError(404, 'Service item not found for your shop');
      }

      db.prepare(`
        UPDATE shop_services
        SET is_available = ?,
            unavailable_reason = ?,
            updated_by_user_id = ?,
            updated_at = datetime('now')
        WHERE id = ? AND shop_id = ?
      `).run(
        data.isAvailable ? 1 : 0,
        data.isAvailable ? null : data.unavailableReason ?? 'Temporarily unavailable at counter',
        req.user!.id,
        serviceId,
        shopId
      );

      recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'shopkeeper',
        action: 'SHOP_SERVICE_TOGGLED',
        targetType: 'shop_service',
        targetId: serviceId,
        metadata: data,
      });

      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      const updated = db.prepare('SELECT * FROM shop_services WHERE id = ?').get(serviceId);
      res.json({ service: updated });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.post('/services', (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const data = createServiceSchema.parse(req.body);
      const result = db
        .prepare(`
          INSERT INTO shop_services (shop_id, category, option_key, display_name, is_available, updated_by_user_id)
          VALUES (?, ?, ?, ?, 1, ?)
        `)
        .run(shopId, data.category, data.optionKey, data.displayName, req.user!.id);

      const created = db.prepare('SELECT * FROM shop_services WHERE id = ?').get(Number(result.lastInsertRowid));
      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      res.status(201).json({ service: created });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.put('/pricing/:ruleId', (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const ruleId = Number(req.params.ruleId);
      const data = updatePricingSchema.parse(req.body);

      const existing = db
        .prepare('SELECT id FROM pricing_rules WHERE id = ? AND shop_id = ?')
        .get(ruleId, shopId);
      if (!existing) {
        throw new AppError(404, 'Pricing rule not found for your shop');
      }

      db.prepare(`
        UPDATE pricing_rules
        SET unit_price_paise = ?,
            description = COALESCE(?, description),
            is_placeholder = 0,
            updated_by_user_id = ?,
            updated_at = datetime('now')
        WHERE id = ? AND shop_id = ?
      `).run(data.unitPricePaise, data.description ?? null, req.user!.id, ruleId, shopId);

      recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'shopkeeper',
        action: 'SHOP_PRICING_UPDATED',
        targetType: 'pricing_rule',
        targetId: ruleId,
        metadata: data,
      });

      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      const updated = db.prepare('SELECT * FROM pricing_rules WHERE id = ?').get(ruleId);
      res.json({ pricingRule: updated });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.post('/announcements', (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      const data = announcementSchema.parse(req.body);
      const result = db
        .prepare(`
          INSERT INTO announcements (shop_id, title, message, severity, is_active, created_by_user_id)
          VALUES (?, ?, ?, ?, 1, ?)
        `)
        .run(shopId, data.title, data.message, data.severity, req.user!.id);

      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      const created = db
        .prepare('SELECT id, title, message, severity, created_at FROM announcements WHERE id = ?')
        .get(Number(result.lastInsertRowid));
      res.status(201).json({ announcement: created });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperControlRouter.delete('/announcements/:id', (req, res, next) => {
    try {
      const shopId = req.user!.shopId!;
      db.prepare('UPDATE announcements SET is_active = 0 WHERE id = ? AND shop_id = ?').run(
        Number(req.params.id),
        shopId
      );
      notifications.emitToAllStudentsOnShop('shop_updated', { shopId });
      res.json({ removed: true });
    } catch (err) {
      next(err);
    }
  });

  return { publicShopsRouter, shopkeeperControlRouter };
}

