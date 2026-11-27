import { Router } from 'express';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import { AppError } from '../../middleware/errorHandler.js';
import { hashPassword } from '../../middleware/auth.js';
import { withTransaction } from '../../db/database.js';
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
  db: DatabaseSync,
  notifications: NotificationService,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): { adminRouter: Router; complaintsRouter: Router } {
  const adminRouter = Router();
  adminRouter.use(requireAuth, requireRole('admin'));

  adminRouter.get('/overview', (_req, res) => {
    const usersCount = db.prepare("SELECT role, COUNT(*) as count FROM users GROUP BY role").all();
    const orderStats = db.prepare("SELECT status, COUNT(*) as count FROM orders GROUP BY status").all();
    const revenue = db
      .prepare("SELECT COALESCE(SUM(amount_paise), 0) as total_paid_paise, COUNT(*) as paid_count FROM payments WHERE status = 'paid'")
      .get();
    const failedPayments = db
      .prepare("SELECT COUNT(*) as count FROM payments WHERE status IN ('failed', 'refund_pending')")
      .get();
    const openComplaints = db
      .prepare("SELECT COUNT(*) as count FROM complaints WHERE status IN ('open', 'in_review')")
      .get();
    const shops = db.prepare('SELECT id, name, operational_status, is_active FROM shops').all();

    res.json({
      usersCount,
      orderStats,
      revenue,
      failedPayments,
      openComplaints,
      shops,
    });
  });

  adminRouter.get('/users', (_req, res) => {
    const users = db
      .prepare(`
        SELECT u.id, u.email, u.role, u.is_active, u.created_at,
               sp.full_name AS student_name, sp.roll_number, sp.department,
               sk.full_name AS shopkeeper_name, sk.shop_id, sk.staff_role
        FROM users u
        LEFT JOIN student_profiles sp ON sp.user_id = u.id
        LEFT JOIN shopkeepers sk ON sk.user_id = u.id
        ORDER BY u.id DESC
      `)
      .all();
    res.json({ users });
  });

  adminRouter.patch('/users/:userId', (req, res, next) => {
    try {
      const targetId = Number(req.params.userId);
      const data = toggleUserSchema.parse(req.body);
      if (targetId === req.user!.id && !data.isActive) {
        throw new AppError(400, 'You cannot deactivate your own admin account');
      }

      const user = db.prepare('SELECT id, role FROM users WHERE id = ?').get(targetId) as
        | { id: number; role: string }
        | undefined;
      if (!user) throw new AppError(404, 'User not found');

      db.prepare("UPDATE users SET is_active = ?, updated_at = datetime('now') WHERE id = ?").run(
        data.isActive ? 1 : 0,
        targetId
      );

      recordAuditLog(db, {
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

  adminRouter.get('/shops', (_req, res) => {
    const shops = db
      .prepare(`
        SELECT s.*, c.code AS campus_code, c.name AS campus_name,
               (SELECT COUNT(*) FROM shopkeepers sk WHERE sk.shop_id = s.id AND sk.is_active = 1) AS staff_count,
               (SELECT COUNT(*) FROM orders o WHERE o.shop_id = s.id) AS total_orders
        FROM shops s
        JOIN campuses c ON c.id = s.campus_id
        ORDER BY s.id ASC
      `)
      .all();
    const campuses = db.prepare('SELECT * FROM campuses ORDER BY id ASC').all();
    res.json({ shops, campuses });
  });

  adminRouter.post('/shops', (req, res, next) => {
    try {
      const data = createShopSchema.parse(req.body);
      const campus = db.prepare('SELECT id FROM campuses WHERE id = ?').get(data.campusId);
      if (!campus) throw new AppError(404, 'Campus not found');

      const shopId = withTransaction(db, () => {
        const resInsert = db
          .prepare(`
            INSERT INTO shops (campus_id, name, location_text, opening_hours_text)
            VALUES (?, ?, ?, ?)
          `)
          .run(data.campusId, data.name, data.locationText, data.openingHoursText ?? 'Mon-Sat, 9:00 AM - 5:00 PM');
        const newShopId = Number(resInsert.lastInsertRowid);

        // Seed baseline services & placeholder prices for the new shop
        db.prepare(`
          INSERT INTO shop_services (shop_id, category, option_key, display_name, is_available)
          VALUES
            (?, 'color_mode', 'bw', 'Black & White', 1),
            (?, 'color_mode', 'color', 'Color Printing', 1),
            (?, 'print_sides', 'single', 'Single-Sided', 1),
            (?, 'print_sides', 'double', 'Double-Sided', 1),
            (?, 'paper_size', 'A4', 'A4 Paper', 1),
            (?, 'binding', 'none', 'No Binding', 1),
            (?, 'binding', 'spiral', 'Spiral Binding', 1)
        `).run(newShopId, newShopId, newShopId, newShopId, newShopId, newShopId, newShopId);

        db.prepare(`
          INSERT INTO pricing_rules (shop_id, rule_type, color_mode, print_sides, paper_size, unit_price_paise, is_placeholder, description)
          VALUES
            (?, 'print_page', 'bw', 'single', 'A4', 100, 1, 'Placeholder rate — A4 B&W Single'),
            (?, 'print_page', 'bw', 'double', 'A4', 75, 1, 'Placeholder rate — A4 B&W Double'),
            (?, 'print_page', 'color', 'single', 'A4', 500, 1, 'Placeholder rate — A4 Color Single')
        `).run(newShopId, newShopId, newShopId);

        recordAuditLog(db, {
          actorUserId: req.user!.id,
          actorRole: 'admin',
          action: 'SHOP_CREATED',
          targetType: 'shop',
          targetId: newShopId,
          metadata: data,
        });

        return newShopId;
      });

      res.status(201).json({ shop: db.prepare('SELECT * FROM shops WHERE id = ?').get(shopId) });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.post('/shopkeepers', (req, res, next) => {
    try {
      const data = createShopkeeperSchema.parse(req.body);
      const shop = db.prepare('SELECT id FROM shops WHERE id = ?').get(data.shopId);
      if (!shop) throw new AppError(404, 'Shop not found');

      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(data.email);
      if (existing) throw new AppError(409, 'Email already registered');

      const userId = withTransaction(db, () => {
        const u = db
          .prepare('INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)')
          .run(data.email, hashPassword(data.password), 'shopkeeper');
        const newId = Number(u.lastInsertRowid);

        db.prepare('INSERT INTO shopkeepers (user_id, shop_id, full_name, staff_role, is_active) VALUES (?, ?, ?, ?, 1)').run(
          newId,
          data.shopId,
          data.fullName,
          data.staffRole
        );

        recordAuditLog(db, {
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

  adminRouter.get('/orders', (_req, res) => {
    const orders = db
      .prepare(`
        SELECT o.id, o.order_number, o.status, o.estimated_total_paise, o.final_total_paise,
               o.submitted_at, o.paid_at, o.completed_at,
               s.name AS shop_name, sp.full_name AS student_name, sp.roll_number
        FROM orders o
        JOIN shops s ON s.id = o.shop_id
        LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
        ORDER BY o.id DESC
        LIMIT 100
      `)
      .all();
    res.json({ orders });
  });

  adminRouter.get('/payments', (_req, res) => {
    const payments = db
      .prepare(`
        SELECT p.*, o.order_number, sp.full_name AS student_name, sp.roll_number
        FROM payments p
        JOIN orders o ON o.id = p.order_id
        LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
        ORDER BY p.id DESC
        LIMIT 100
      `)
      .all();
    res.json({ payments });
  });

  adminRouter.get('/complaints', (_req, res) => {
    const complaints = db
      .prepare(`
        SELECT c.*, o.order_number, o.status AS order_status, u.email AS raised_by_email
        FROM complaints c
        JOIN orders o ON o.id = c.order_id
        JOIN users u ON u.id = c.raised_by_user_id
        ORDER BY c.id DESC
      `)
      .all();
    res.json({ complaints });
  });

  adminRouter.patch('/complaints/:complaintId', (req, res, next) => {
    try {
      const complaintId = Number(req.params.complaintId);
      const data = resolveComplaintSchema.parse(req.body);
      const existing = db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId) as
        | Record<string, unknown>
        | undefined;
      if (!existing) throw new AppError(404, 'Complaint not found');

      db.prepare(`
        UPDATE complaints
        SET status = ?, admin_resolution_note = ?, resolved_by_user_id = ?, updated_at = datetime('now')
        WHERE id = ?
      `).run(data.status, data.resolutionNote, req.user!.id, complaintId);

      recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'admin',
        action: 'COMPLAINT_UPDATED',
        targetType: 'complaint',
        targetId: complaintId,
        reason: data.resolutionNote,
        metadata: { status: data.status },
      });

      notifications.notifyUser({
        userId: Number(existing.raised_by_user_id),
        orderId: Number(existing.order_id),
        type: 'complaint_update',
        title: `Complaint Update (${data.status})`,
        message: data.resolutionNote,
      });

      res.json({ complaint: db.prepare('SELECT * FROM complaints WHERE id = ?').get(complaintId) });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/settings', (_req, res) => {
    const settings = db.prepare('SELECT * FROM platform_settings WHERE id = 1').get();
    res.json({ settings });
  });

  adminRouter.put('/settings', (req, res, next) => {
    try {
      const data = settingsSchema.parse(req.body);
      db.prepare(`
        UPDATE platform_settings
        SET max_file_size_mb = ?, max_files_per_order = ?, default_retention_days = ?,
            payment_expiry_hours = ?, allow_self_registration = ?, updated_at = datetime('now')
        WHERE id = 1
      `).run(
        data.maxFileSizeMb,
        data.maxFilesPerOrder,
        data.defaultRetentionDays,
        data.paymentExpiryHours,
        data.allowSelfRegistration ? 1 : 0
      );

      recordAuditLog(db, {
        actorUserId: req.user!.id,
        actorRole: 'admin',
        action: 'PLATFORM_SETTINGS_UPDATED',
        targetType: 'platform_settings',
        targetId: 1,
        metadata: data,
      });

      res.json({ settings: db.prepare('SELECT * FROM platform_settings WHERE id = 1').get() });
    } catch (err) {
      next(err);
    }
  });

  adminRouter.get('/audit-logs', (_req, res) => {
    const logs = db
      .prepare(`
        SELECT a.*, u.email AS actor_email
        FROM audit_logs a
        LEFT JOIN users u ON u.id = a.actor_user_id
        ORDER BY a.id DESC
        LIMIT 150
      `)
      .all();
    res.json({ logs });
  });

  // Shared Complaints Router for Students / Shopkeepers
  const complaintsRouter = Router();
  complaintsRouter.use(requireAuth);

  complaintsRouter.get('/', (req, res) => {
    const rows = db
      .prepare(`
        SELECT c.*, o.order_number
        FROM complaints c
        JOIN orders o ON o.id = c.order_id
        WHERE c.raised_by_user_id = ?
        ORDER BY c.id DESC
      `)
      .all(req.user!.id);
    res.json({ complaints: rows });
  });

  complaintsRouter.post('/', (req, res, next) => {
    try {
      const data = createComplaintSchema.parse(req.body);
      const order = db.prepare('SELECT id, student_id, shop_id FROM orders WHERE id = ?').get(data.orderId) as
        | { id: number; student_id: number; shop_id: number }
        | undefined;
      if (!order) throw new AppError(404, 'Order not found');

      if (req.user!.role === 'student' && order.student_id !== req.user!.id) {
        throw new AppError(403, 'You can only raise complaints on your own orders');
      }
      if (req.user!.role === 'shopkeeper' && order.shop_id !== req.user!.shopId) {
        throw new AppError(403, 'You can only report issues on orders for your shop');
      }

      const result = db
        .prepare(`
          INSERT INTO complaints (order_id, raised_by_user_id, category, subject, description)
          VALUES (?, ?, ?, ?, ?)
        `)
        .run(data.orderId, req.user!.id, data.category, data.subject, data.description);

      const created = db.prepare('SELECT * FROM complaints WHERE id = ?').get(Number(result.lastInsertRowid));
      res.status(201).json({ complaint: created });
    } catch (err) {
      next(err);
    }
  });

  return { adminRouter, complaintsRouter };
}

