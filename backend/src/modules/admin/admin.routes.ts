import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../../db/database.js';
import { AppError } from '../../middleware/errorHandler.js';
import { hashPassword } from '../../middleware/auth.js';
import { recordAuditLog } from '../../utils/audit.js';
import type { NotificationService } from '../notifications/notification.service.js';

const toggleUserSchema = z.object({
  isActive: z.boolean(),
  reason: z.string().trim().max(250).optional(),
});

const createShopSchema = z.object({
  campusId: z.number().int().positive(),
  name: z.string().trim().min(3).max(120),
  locationText: z.string().trim().min(3).max(160),
  openingHoursText: z.string().trim().min(3).max(120).optional(),
});

const createShopkeeperSchema = z.object({
  shopId: z.number().int().positive(),
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(8).max(128),
  fullName: z.string().trim().min(2).max(100),
  staffRole: z.enum(['owner', 'staff']).default('staff'),
});

const createComplaintSchema = z.object({
  orderId: z.number().int().positive(),
  category: z.enum(['payment_issue', 'print_quality', 'delay', 'refund', 'other']),
  subject: z.string().trim().min(4).max(120),
  description: z.string().trim().min(10).max(1000),
});

const resolveComplaintSchema = z.object({
  status: z.enum(['in_review', 'resolved', 'dismissed']),
  resolutionNote: z.string().trim().min(3).max(600),
});

const settingsSchema = z.object({
  maxFileSizeMb: z.number().int().min(1).max(200),
  maxFilesPerOrder: z.number().int().min(1).max(100),
  defaultRetentionDays: z.number().int().min(1).max(180),
  paymentExpiryHours: z.number().int().min(1).max(168),
  allowSelfRegistration: z.boolean(),
});

export function createAdminRouter(
  db: DbClient,
  notifications: NotificationService,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): { adminRouter: Router; complaintsRouter: Router } {
  const adminRouter = Router();
  adminRouter.use(requireAuth, requireRole('admin'));

  adminRouter.get('/overview', async (_req, res, next) => {
    try {
      const usersCount = await db.queryAll('SELECT role, COUNT(*) as count FROM users GROUP BY role');
      const orderStats = await db.queryAll('SELECT status, COUNT(*) as count FROM orders GROUP BY status');
      const revenue = await db.queryOne(
        "SELECT COALESCE(SUM(amount_paise), 0) as total_paid_paise, COUNT(*) as paid_count FROM payments WHERE status = 'paid'"
      );
      const failedPayments = await db.queryOne(
        "SELECT COUNT(*) as count FROM payments WHERE status IN ('failed', 'refund_pending')"
      );
      const openComplaints = await db.queryOne(
        "SELECT COUNT(*) as count FROM complaints WHERE status IN ('open', 'in_review')"
      );
      const shops = await db.queryAll('SELECT id, name, operational_status, is_active FROM shops');

      res.json({
        usersCount,
        orderStats,
        revenue,
        failedPayments,
        openComplaints,
        shops,
      });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/users', async (_req, res, next) => {
    try {
      const users = await db.queryAll(`
        SELECT u.id, u.email, u.role, u.is_active, u.created_at,
               sp.full_name AS student_name, sp.roll_number, sp.department,
               sk.full_name AS shopkeeper_name, sk.shop_id, sk.staff_role
        FROM users u
        LEFT JOIN student_profiles sp ON sp.user_id = u.id
        LEFT JOIN shopkeepers sk ON sk.user_id = u.id
        ORDER BY u.id DESC
      `);
      res.json({ users });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.patch('/users/:userId', async (req, res, next) => {
    try {
      const targetId = Number(req.params.userId);
      const data = toggleUserSchema.parse(req.body);
      if (targetId === req.user!.id && !data.isActive) {
        throw new AppError(400, 'You cannot deactivate your own admin account');
      }

      const user = await db.queryOne<{ id: number; role: string }>('SELECT id, role FROM users WHERE id = ?', [
        targetId,
      ]);
      if (!user) throw new AppError(404, 'User not found');

      await db.execute("UPDATE users SET is_active = ?, updated_at = datetime('now') WHERE id = ?", [
        data.isActive ? 1 : 0,
        targetId,
      ]);

      await recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'admin',
        action: data.isActive ? 'USER_ACTIVATED' : 'USER_DEACTIVATED',
        targetType: 'user',
        targetId,
        reason: data.reason ?? null,
      });

      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/shops', async (_req, res, next) => {
    try {
      const shops = await db.queryAll(`
        SELECT s.*, c.code AS campus_code, c.name AS campus_name,
               (SELECT COUNT(*) FROM shopkeepers sk WHERE sk.shop_id = s.id AND sk.is_active = 1) AS staff_count,
               (SELECT COUNT(*) FROM orders o WHERE o.shop_id = s.id) AS total_orders
        FROM shops s
        JOIN campuses c ON c.id = s.campus_id
        ORDER BY s.id ASC
      `);
      const campuses = await db.queryAll('SELECT * FROM campuses ORDER BY id ASC');
      res.json({ shops, campuses });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.post('/shops', async (req, res, next) => {
    try {
      const data = createShopSchema.parse(req.body);
      const campus = await db.queryOne('SELECT id FROM campuses WHERE id = ?', [data.campusId]);
      if (!campus) throw new AppError(404, 'Campus not found');

      const shopId = await db.transaction(async (tx) => {
        const newShopId = await tx.insert(
          `
          INSERT INTO shops (campus_id, name, location_text, opening_hours_text)
          VALUES (?, ?, ?, ?)
        `,
          [data.campusId, data.name, data.locationText, data.openingHoursText ?? 'Mon-Sat, 9:00 AM - 5:00 PM']
        );

        await tx.execute(
          `
          INSERT INTO shop_services (shop_id, category, option_key, display_name, is_available)
          VALUES
            (?, 'color_mode', 'bw', 'Black & White', 1),
            (?, 'color_mode', 'color', 'Color Printing', 1),
            (?, 'print_sides', 'single', 'Single-Sided', 1),
            (?, 'print_sides', 'double', 'Double-Sided', 1),
            (?, 'paper_size', 'A4', 'A4 Paper', 1),
            (?, 'binding', 'none', 'No Binding', 1),
            (?, 'binding', 'spiral', 'Spiral Binding', 1)
        `,
          [newShopId, newShopId, newShopId, newShopId, newShopId, newShopId, newShopId]
        );

        await tx.execute(
          `
          INSERT INTO pricing_rules (shop_id, rule_type, color_mode, print_sides, paper_size, binding_type, unit_price_paise, is_placeholder, description)
          VALUES
            (?, 'print_page', 'bw', 'single', 'A4', NULL, 300, 0, 'Standard print rate — A4 BW single (₹3.00 per printed page)'),
            (?, 'print_page', 'bw', 'double', 'A4', NULL, 300, 0, 'Standard print rate — A4 BW double (₹3.00 per printed page)'),
            (?, 'print_page', 'color', 'single', 'A4', NULL, 300, 0, 'Standard print rate — A4 COLOR single (₹3.00 per printed page)'),
            (?, 'print_page', 'color', 'double', 'A4', NULL, 300, 0, 'Standard print rate — A4 COLOR double (₹3.00 per printed page)'),
            (?, 'binding', NULL, NULL, NULL, 'none', 0, 0, 'No binding fee'),
            (?, 'binding', NULL, NULL, NULL, 'spiral', 4000, 0, 'Standard binding rate — Spiral Binding (₹40.00 per document)')
        `,
          [newShopId, newShopId, newShopId, newShopId, newShopId, newShopId]
        );

        await recordAuditLog(tx, {
          actorUserId: req.user!.id,
          actorRole: 'admin',
          action: 'SHOP_CREATED',
          targetType: 'shop',
          targetId: newShopId,
          metadata: data,
        });

        return newShopId;
      });

      res.status(201).json({ shop: await db.queryOne('SELECT * FROM shops WHERE id = ?', [shopId]) });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.post('/shopkeepers', async (req, res, next) => {
    try {
      const data = createShopkeeperSchema.parse(req.body);
      const shop = await db.queryOne('SELECT id FROM shops WHERE id = ?', [data.shopId]);
      if (!shop) throw new AppError(404, 'Shop not found');

      const existing = await db.queryOne('SELECT id FROM users WHERE email = ?', [data.email]);
      if (existing) throw new AppError(409, 'Email already registered');

      const userId = await db.transaction(async (tx) => {
        const newId = await tx.insert(
          'INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)',
          [data.email, hashPassword(data.password), 'shopkeeper']
        );

        await tx.execute(
          'INSERT INTO shopkeepers (user_id, shop_id, full_name, staff_role, is_active) VALUES (?, ?, ?, ?, 1)',
          [newId, data.shopId, data.fullName, data.staffRole]
        );

        await recordAuditLog(tx, {
          actorUserId: req.user!.id,
          actorRole: 'admin',
          action: 'SHOPKEEPER_CREATED',
          targetType: 'user',
          targetId: newId,
          metadata: { shopId: data.shopId, staffRole: data.staffRole },
        });
        return newId;
      });

      res.status(201).json({ userId });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/orders', async (_req, res, next) => {
    try {
      const orders = await db.queryAll(`
        SELECT o.id, o.order_number, o.status, o.estimated_total_paise, o.final_total_paise,
               o.submitted_at, o.paid_at, o.completed_at,
               s.name AS shop_name, sp.full_name AS student_name, sp.roll_number
        FROM orders o
        JOIN shops s ON s.id = o.shop_id
        LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
        ORDER BY o.id DESC
        LIMIT 100
      `);
      res.json({ orders });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/payments', async (_req, res, next) => {
    try {
      const payments = await db.queryAll(`
        SELECT p.*, o.order_number, sp.full_name AS student_name, sp.roll_number
        FROM payments p
        JOIN orders o ON o.id = p.order_id
        LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
        ORDER BY p.id DESC
        LIMIT 100
      `);
      res.json({ payments });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/complaints', async (_req, res, next) => {
    try {
      const complaints = await db.queryAll(`
        SELECT c.*, o.order_number, o.status AS order_status, u.email AS raised_by_email
        FROM complaints c
        JOIN orders o ON o.id = c.order_id
        JOIN users u ON u.id = c.raised_by_user_id
        ORDER BY c.id DESC
      `);
      res.json({ complaints });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.patch('/complaints/:complaintId', async (req, res, next) => {
    try {
      const complaintId = Number(req.params.complaintId);
      const data = resolveComplaintSchema.parse(req.body);
      const existing = await db.queryOne<Record<string, unknown>>('SELECT * FROM complaints WHERE id = ?', [
        complaintId,
      ]);
      if (!existing) throw new AppError(404, 'Complaint not found');

      await db.execute(
        `
        UPDATE complaints
        SET status = ?, admin_resolution_note = ?, resolved_by_user_id = ?, updated_at = datetime('now')
        WHERE id = ?
      `,
        [data.status, data.resolutionNote, req.user!.id, complaintId]
      );

      await recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'admin',
        action: 'COMPLAINT_UPDATED',
        targetType: 'complaint',
        targetId: complaintId,
        reason: data.resolutionNote,
        metadata: { status: data.status },
      });

      await notifications.notifyUser({
        userId: Number(existing.raised_by_user_id),
        orderId: Number(existing.order_id),
        type: 'complaint_update',
        title: `Complaint Update (${data.status})`,
        message: data.resolutionNote,
      });

      res.json({ complaint: await db.queryOne('SELECT * FROM complaints WHERE id = ?', [complaintId]) });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/settings', async (_req, res, next) => {
    try {
      const settings = await db.queryOne('SELECT * FROM platform_settings WHERE id = 1');
      res.json({ settings });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.put('/settings', async (req, res, next) => {
    try {
      const data = settingsSchema.parse(req.body);
      await db.execute(
        `
        UPDATE platform_settings
        SET max_file_size_mb = ?, max_files_per_order = ?, default_retention_days = ?,
            payment_expiry_hours = ?, allow_self_registration = ?, updated_at = datetime('now')
        WHERE id = 1
      `,
        [
          data.maxFileSizeMb,
          data.maxFilesPerOrder,
          data.defaultRetentionDays,
          data.paymentExpiryHours,
          data.allowSelfRegistration ? 1 : 0,
        ]
      );

      await recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'admin',
        action: 'PLATFORM_SETTINGS_UPDATED',
        targetType: 'platform_settings',
        targetId: 1,
        metadata: data,
      });

      res.json({ settings: await db.queryOne('SELECT * FROM platform_settings WHERE id = 1') });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/audit-logs', async (_req, res, next) => {
    try {
      const logs = await db.queryAll(`
        SELECT a.*, u.email AS actor_email
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.actor_user_id
        ORDER BY a.id DESC
        LIMIT 150
      `);
      res.json({ logs });
    } catch (err) {
      next(err);
    }
  });

  // Shared Complaints Router for Students / Shopkeepers
  const complaintsRouter = Router();
  complaintsRouter.use(requireAuth);

  complaintsRouter.get('/', async (req, res, next) => {
    try {
      const rows = await db.queryAll(
        `
        SELECT c.*, o.order_number
        FROM complaints c
        JOIN orders o ON o.id = c.order_id
        WHERE c.raised_by_user_id = ?
        ORDER BY c.id DESC
      `,
        [req.user!.id]
      );
      res.json({ complaints: rows });
    } catch (err) {
      next(err);
    }
  });

  complaintsRouter.post('/', async (req, res, next) => {
    try {
      const data = createComplaintSchema.parse(req.body);
      const order = await db.queryOne<{ id: number; student_id: number; shop_id: number }>(
        'SELECT id, student_id, shop_id FROM orders WHERE id = ?',
        [data.orderId]
      );
      if (!order) throw new AppError(404, 'Order not found');

      if (req.user!.role === 'student' && order.student_id !== req.user!.id) {
        throw new AppError(403, 'You can only raise complaints on your own orders');
      }
      if (req.user!.role === 'shopkeeper' && order.shop_id !== req.user!.shopId) {
        throw new AppError(403, 'You can only report issues on orders for your shop');
      }

      const newId = await db.insert(
        `
        INSERT INTO complaints (order_id, raised_by_user_id, category, subject, description)
        VALUES (?, ?, ?, ?, ?)
      `,
        [data.orderId, req.user!.id, data.category, data.subject, data.description]
      );

      const created = await db.queryOne('SELECT * FROM complaints WHERE id = ?', [newId]);
      res.status(201).json({ complaint: created });
    } catch (err) {
      next(err);
    }
  });

  return { adminRouter, complaintsRouter };
}
