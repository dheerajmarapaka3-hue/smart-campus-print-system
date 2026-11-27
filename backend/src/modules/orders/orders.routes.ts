import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { EnvConfig } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import { withTransaction } from '../../db/database.js';
import { getFileCategory } from '../uploads/fileAnalyzer.js';
import { calculateFilePrintPrice, validateLiveShopAvailability } from './pricing.js';
import { assertValidTransition, type OrderStatus } from './stateMachine.js';
import type { NotificationService } from '../notifications/notification.service.js';
import { recordAuditLog } from '../../utils/audit.js';

const itemConfigSchema = z.object({
  stagedUploadId: z.number().int().positive(),
  colorMode: z.string().min(1).max(30),
  printSides: z.string().min(1).max(30),
  copies: z.number().int().min(1).max(500),
  paperSize: z.string().min(1).max(30),
  pageRange: z.string().trim().max(80).default('all'),
  bindingType: z.string().min(1).max(30).default('none'),
  slidesPerSheet: z.number().int().refine((v) => [1, 2, 4, 6, 9].includes(v), {
    message: 'Slides per sheet must be 1, 2, 4, 6, or 9',
  }).default(1),
  photoOption: z.enum(['standard', 'photo_paper']).default('standard'),
  fileNotes: z.string().trim().max(300).optional(),
});

const estimateSchema = z.object({
  shopId: z.number().int().positive(),
  items: z.array(itemConfigSchema).min(1),
});

const createOrderSchema = z.object({
  shopId: z.number().int().positive(),
  idempotencyKey: z.string().trim().min(8).max(100),
  studentNotes: z.string().trim().max(500).optional(),
  deadlineNote: z.string().trim().max(120).optional(),
  items: z.array(itemConfigSchema).min(1),
});

const reviewOrderSchema = z.discriminatedUnion('decision', [
  z.object({
    decision: z.literal('accept'),
    finalTotalPaise: z.number().int().min(0).max(5000000),
    priceAdjustmentNote: z.string().trim().max(400).optional(),
    fileUpdates: z
      .array(
        z.object({
          orderFileId: z.number().int().positive(),
          verifiedPagesOrSlides: z.number().int().min(1).max(5000).optional(),
          colorMode: z.string().optional(),
          printSides: z.string().optional(),
          copies: z.number().int().min(1).max(500).optional(),
          paperSize: z.string().optional(),
          bindingType: z.string().optional(),
          confirmedItemTotalPaise: z.number().int().min(0).optional(),
        })
      )
      .optional(),
  }),
  z.object({
    decision: z.literal('reject'),
    rejectionReason: z.string().trim().min(5, 'Please provide a clear rejection reason for the student').max(500),
  }),
]);

const transitionStatusSchema = z.object({
  status: z.enum(['printing', 'ready_for_pickup', 'completed', 'refund_pending']),
  note: z.string().trim().max(300).optional(),
  undoCompletion: z.boolean().optional(),
});

export function createOrdersRouter(
  db: DatabaseSync,
  env: EnvConfig,
  notifications: NotificationService,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): { studentOrdersRouter: Router; shopkeeperOrdersRouter: Router } {
  const studentOrdersRouter = Router();

  studentOrdersRouter.post('/estimate', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const data = estimateSchema.parse(req.body);
      const shop = db.prepare('SELECT id FROM shops WHERE id = ? AND is_active = 1').get(data.shopId);
      if (!shop) throw new AppError(404, 'Shop not found');

      let totalPaise = 0;
      const breakdown = data.items.map((item) => {
        const staged = db
          .prepare('SELECT * FROM staged_uploads WHERE id = ? AND student_id = ?')
          .get(item.stagedUploadId, req.user!.id) as Record<string, unknown> | undefined;
        if (!staged) {
          throw new AppError(404, `Uploaded file #${item.stagedUploadId} was not found or expired`);
        }

        const cat = getFileCategory(String(staged.file_extension));
        const pages = Number(staged.detected_pages_or_slides ?? 1);
        const calc = calculateFilePrintPrice(db, data.shopId, pages, cat, item);
        totalPaise += calc.itemTotalPaise;

        return {
          stagedUploadId: item.stagedUploadId,
          ...calc,
        };
      });

      res.json({ estimatedTotalPaise: totalPaise, breakdown });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.post('/', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const data = createOrderSchema.parse(req.body);

      // Idempotency check prevents duplicate orders on lagging double-clicks
      const duplicateOrder = db
        .prepare('SELECT id, order_number, status FROM orders WHERE student_id = ? AND idempotency_key = ?')
        .get(req.user!.id, data.idempotencyKey) as { id: number; order_number: string; status: string } | undefined;
      if (duplicateOrder) {
        const full = loadFullOrder(db, duplicateOrder.id);
        res.status(200).json({ order: full, deduplicated: true });
        return;
      }

      const settings = db
        .prepare('SELECT max_files_per_order FROM platform_settings WHERE id = 1')
        .get() as { max_files_per_order: number } | undefined;
      const maxFiles = settings?.max_files_per_order ?? 20;
      if (data.items.length > maxFiles) {
        throw new AppError(400, `Maximum ${maxFiles} files allowed per order`);
      }

      const shop = db.prepare('SELECT * FROM shops WHERE id = ? AND is_active = 1').get(data.shopId) as
        | Record<string, unknown>
        | undefined;
      if (!shop) throw new AppError(404, 'Selected shop was not found');

      if (shop.operational_status === 'paused') {
        throw new AppError(
          409,
          'This shop has temporarily paused incoming orders due to workload. Please check shop announcements.',
          'SHOP_PAUSED'
        );
      }
      if (shop.operational_status === 'closed' && Number(shop.allow_orders_when_closed) !== 1) {
        throw new AppError(
          409,
          `Shop is currently closed (${String(shop.opening_hours_text)}). New orders are disabled until opening.`,
          'SHOP_CLOSED'
        );
      }

      // Check for duplicate stagedUploadId inside same payload
      const seenUploadIds = new Set<number>();
      for (const item of data.items) {
        if (seenUploadIds.has(item.stagedUploadId)) {
          throw new AppError(400, 'Each uploaded file can only be attached once per order item');
        }
        seenUploadIds.add(item.stagedUploadId);
      }

      const orderId = withTransaction(db, () => {
        const stagedFiles: Array<{
          staged: Record<string, unknown>;
          item: z.infer<typeof itemConfigSchema>;
          calc: ReturnType<typeof calculateFilePrintPrice>;
        }> = [];

        let estimatedTotalPaise = 0;

        for (const item of data.items) {
          const staged = db
            .prepare("SELECT * FROM staged_uploads WHERE id = ? AND student_id = ? AND expires_at > datetime('now')")
            .get(item.stagedUploadId, req.user!.id) as Record<string, unknown> | undefined;

          if (!staged) {
            throw new AppError(400, `Uploaded file #${item.stagedUploadId} expired or does not exist`);
          }

          // Live availability check right at submission prevents mid-form race conditions
          validateLiveShopAvailability(db, data.shopId, item);

          const cat = getFileCategory(String(staged.file_extension));
          const detectedPages = Number(staged.detected_pages_or_slides ?? 1);
          const calc = calculateFilePrintPrice(db, data.shopId, detectedPages, cat, item);
          estimatedTotalPaise += calc.itemTotalPaise;

          stagedFiles.push({ staged, item, calc });
        }

        const tempOrderNum = `TMP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const orderInsert = db
          .prepare(`
            INSERT INTO orders (
              order_number, student_id, shop_id, status, estimated_total_paise,
              student_notes, deadline_note, idempotency_key
            ) VALUES (?, ?, ?, 'pending_review', ?, ?, ?, ?)
          `)
          .run(
            tempOrderNum,
            req.user!.id,
            data.shopId,
            estimatedTotalPaise,
            data.studentNotes ?? null,
            data.deadlineNote ?? null,
            data.idempotencyKey
          );

        const newOrderId = Number(orderInsert.lastInsertRowid);
        const humanOrderNumber = `HTM-${1000 + newOrderId}`;
        db.prepare('UPDATE orders SET order_number = ? WHERE id = ?').run(humanOrderNumber, newOrderId);

        const orderStorageDir = path.join(env.storageRoot, 'orders', String(newOrderId));
        fs.mkdirSync(orderStorageDir, { recursive: true });

        for (const { staged, item, calc } of stagedFiles) {
          const oldAbs = path.resolve(env.storageRoot, String(staged.storage_key));
          const fileNameOnly = path.basename(String(staged.storage_key));
          const newRelKey = path.posix.join('orders', String(newOrderId), fileNameOnly);
          const newAbs = path.join(orderStorageDir, fileNameOnly);

          if (oldAbs.startsWith(env.storageRoot) && fs.existsSync(oldAbs)) {
            fs.renameSync(oldAbs, newAbs);
          }

          let newConvertedKey: string | null = null;
          if (staged.converted_pdf_key) {
            newConvertedKey = String(staged.converted_pdf_key);
          }

          const fileInsert = db
            .prepare(`
              INSERT INTO order_files (
                order_id, original_filename, file_extension, mime_type, file_size_bytes,
                sha256_hash, storage_key, converted_pdf_key, preview_json,
                detected_pages_or_slides, analysis_status, analysis_note
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `)
            .run(
              newOrderId,
              staged.original_filename as string,
              staged.file_extension as string,
              staged.mime_type as string,
              staged.file_size_bytes as number,
              staged.sha256_hash as string,
              newRelKey,
              newConvertedKey,
              (staged.preview_json as string | null) ?? null,
              (staged.detected_pages_or_slides as number | null) ?? null,
              staged.analysis_status as string,
              (staged.analysis_note as string | null) ?? null
            );

          const orderFileId = Number(fileInsert.lastInsertRowid);
          const snapshot = {
            ...item,
            pricing: calc,
            capturedAt: new Date().toISOString(),
          };

          db.prepare(`
            INSERT INTO print_configurations (
              order_file_id, color_mode, print_sides, copies, paper_size, page_range,
              binding_type, slides_per_sheet, photo_option, file_notes,
              estimated_unit_paise, estimated_binding_paise, estimated_item_total_paise,
              config_snapshot_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            orderFileId,
            item.colorMode,
            item.printSides,
            item.copies,
            item.paperSize,
            item.pageRange,
            item.bindingType,
            item.slidesPerSheet,
            item.photoOption,
            item.fileNotes ?? null,
            calc.unitPagePaise,
            calc.bindingPaisePerCopy,
            calc.itemTotalPaise,
            JSON.stringify(snapshot)
          );

          db.prepare('DELETE FROM staged_uploads WHERE id = ?').run(staged.id as number);
        }

        db.prepare(`
          INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
          VALUES (?, NULL, 'pending_review', ?, 'Order submitted by student')
        `).run(newOrderId, req.user!.id);

        return { newOrderId, humanOrderNumber, estimatedTotalPaise };
      });

      notifications.notifyUser({
        userId: req.user!.id,
        orderId: orderId.newOrderId,
        type: 'order_submitted',
        title: `Order ${orderId.humanOrderNumber} Submitted`,
        message: 'Your print order has been sent to the shopkeeper for file inspection and final price confirmation.',
      });

      notifications.notifyShopkeepers({
        shopId: data.shopId,
        orderId: orderId.newOrderId,
        type: 'new_order',
        title: `New Order ${orderId.humanOrderNumber}`,
        message: `${req.user!.fullName} submitted ${data.items.length} file(s) — Est. ₹${(
          orderId.estimatedTotalPaise / 100
        ).toFixed(2)}.`,
      });

      const order = loadFullOrder(db, orderId.newOrderId);
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.get('/', requireAuth, requireRole('student'), (req, res) => {
    const rows = db
      .prepare(`
        SELECT o.*, s.name AS shop_name,
               (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id) AS file_count,
               (SELECT COALESCE(SUM(COALESCE(f.verified_pages_or_slides, f.detected_pages_or_slides, 1) * pc.copies), 0)
                FROM order_files f JOIN print_configurations pc ON pc.order_file_id = f.id
                WHERE f.order_id = o.id) AS total_pages
        FROM orders o
        JOIN shops s ON s.id = o.shop_id
        WHERE o.student_id = ?
        ORDER BY o.created_at DESC, o.id DESC
      `)
      .all(req.user!.id);

    res.json({ orders: rows });
  });

  studentOrdersRouter.get('/:orderId', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = loadFullOrder(db, orderId);
      if (Number(order.student_id) !== req.user!.id) {
        throw new AppError(403, 'You do not have permission to view this order');
      }
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.post('/:orderId/cancel', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown> | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (Number(order.student_id) !== req.user!.id) {
        throw new AppError(403, 'You can only cancel your own orders');
      }

      const currentStatus = String(order.status) as OrderStatus;
      if (!['pending_review', 'awaiting_payment'].includes(currentStatus)) {
        throw new AppError(
          409,
          'Orders cannot be self-cancelled once payment is verified or printing has begun. Please raise a complaint or contact the shop.',
          'CANNOT_SELF_CANCEL'
        );
      }

      withTransaction(db, () => {
        assertValidTransition(currentStatus, 'cancelled');
        db.prepare("UPDATE orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(orderId);
        db.prepare(`
          INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
          VALUES (?, ?, 'cancelled', ?, 'Cancelled by student before payment')
        `).run(orderId, currentStatus, req.user!.id);
      });

      notifications.notifyShopkeepers({
        shopId: Number(order.shop_id),
        orderId,
        type: 'order_cancelled',
        title: `Order ${String(order.order_number)} Cancelled`,
        message: `${req.user!.fullName} cancelled order before payment.`,
      });

      res.json({ order: loadFullOrder(db, orderId) });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.post('/:orderId/clone', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = loadFullOrder(db, orderId);
      if (Number(order.student_id) !== req.user!.id) {
        throw new AppError(403, 'You can only reorder your own orders');
      }

      const clonedItems: Array<Record<string, unknown>> = [];
      const warnings: string[] = [];

      const services = db
        .prepare('SELECT category, option_key, is_available, display_name FROM shop_services WHERE shop_id = ?')
        .all(Number(order.shop_id)) as Array<{
        category: string;
        option_key: string;
        is_available: number;
        display_name: string;
      }>;

      const isAvail = (cat: string, key: string) =>
        services.find((s) => s.category === cat && s.option_key === key)?.is_available === 1;

      const stagedDir = path.join(env.storageRoot, 'staged');
      fs.mkdirSync(stagedDir, { recursive: true });

      const files = (order.files as Array<Record<string, unknown>>) ?? [];
      for (const file of files) {
        const srcAbs = path.resolve(env.storageRoot, String(file.storage_key));
        if (file.files_purged_at || !fs.existsSync(srcAbs)) {
          warnings.push(`"${String(file.original_filename)}" was deleted after retention expiry — please re-upload it.`);
          continue;
        }

        const newName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${String(file.file_extension)}`;
        const destAbs = path.join(stagedDir, newName);
        fs.copyFileSync(srcAbs, destAbs);
        const destRel = path.posix.join('staged', newName);

        const insertStaged = db
          .prepare(`
            INSERT INTO staged_uploads (
              student_id, original_filename, file_extension, mime_type, file_size_bytes,
              sha256_hash, storage_key, converted_pdf_key, detected_pages_or_slides,
              analysis_status, analysis_note, preview_json, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+24 hours'))
          `)
          .run(
            req.user!.id,
            file.original_filename as string,
            file.file_extension as string,
            file.mime_type as string,
            file.file_size_bytes as number,
            file.sha256_hash as string,
            destRel,
            (file.converted_pdf_key as string | null) ?? null,
            (file.detected_pages_or_slides as number | null) ?? null,
            file.analysis_status as string,
            (file.analysis_note as string | null) ?? null,
            file.previewData ? JSON.stringify(file.previewData) : null
          );

        const config = file.config as Record<string, unknown>;
        if (!isAvail('color_mode', String(config.color_mode))) {
          warnings.push(`${String(file.original_filename)}: previous color option is currently unavailable.`);
        }
        if (!isAvail('binding', String(config.binding_type))) {
          warnings.push(`${String(file.original_filename)}: previous binding option is currently unavailable.`);
        }

        clonedItems.push({
          upload: {
            id: Number(insertStaged.lastInsertRowid),
            originalFilename: file.original_filename,
            extension: file.file_extension,
            category: getFileCategory(String(file.file_extension)),
            mimeType: file.mime_type,
            fileSizeBytes: file.file_size_bytes,
            detectedPagesOrSlides: file.detected_pages_or_slides,
            analysisStatus: file.analysis_status,
            analysisNote: file.analysis_note,
            hasConvertedPdf: Boolean(file.converted_pdf_key),
            previewData: file.previewData ?? {},
          },
          config: {
            colorMode: config.color_mode,
            printSides: config.print_sides,
            copies: config.copies,
            paperSize: config.paper_size,
            pageRange: config.page_range,
            bindingType: config.binding_type,
            slidesPerSheet: config.slides_per_sheet,
            photoOption: config.photo_option,
            fileNotes: config.file_notes ?? '',
          },
        });
      }

      res.json({
        shopId: order.shop_id,
        studentNotes: order.student_notes ?? '',
        clonedItems,
        warnings,
      });
    } catch (err) {
      next(err);
    }
  });

  // Shopkeeper Order Routes
  const shopkeeperOrdersRouter = Router();
  shopkeeperOrdersRouter.use(requireAuth, requireRole('shopkeeper'));

  shopkeeperOrdersRouter.get('/', (req, res) => {
    const shopId = req.user!.shopId!;
    const statusFilter = typeof req.query.status === 'string' ? req.query.status : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    let query = `
      SELECT o.*, sp.full_name AS student_name, sp.roll_number, sp.phone AS student_phone,
             u.email AS student_email, lu.email AS locked_by_email,
             (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id) AS file_count,
             (SELECT COALESCE(SUM(COALESCE(f.verified_pages_or_slides, f.detected_pages_or_slides, 1) * pc.copies), 0)
              FROM order_files f JOIN print_configurations pc ON pc.order_file_id = f.id
              WHERE f.order_id = o.id) AS total_pages
      FROM orders o
      JOIN users u ON u.id = o.student_id
      LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
      LEFT JOIN users lu ON lu.id = o.locked_by_user_id
      WHERE o.shop_id = ?
    `;

    const params: Array<string | number> = [shopId];

    if (statusFilter) {
      const statuses = statusFilter.split(',').map((s) => s.trim()).filter(Boolean);
      if (statuses.length > 0) {
        query += ` AND o.status IN (${statuses.map(() => '?').join(',')})`;
        params.push(...statuses);
      }
    }

    if (search) {
      query += ` AND (LOWER(o.order_number) LIKE ? OR LOWER(COALESCE(sp.full_name, '')) LIKE ? OR LOWER(COALESCE(sp.roll_number, '')) LIKE ?)`;
      const like = `%${search}%`;
      params.push(like, like, like);
    }

    // Paid queue strictly sorted FIFO by paid_at; other views sorted newest first or submitted FIFO
    if (statusFilter === 'paid_queued') {
      query += ' ORDER BY o.paid_at ASC, o.id ASC';
    } else if (statusFilter === 'pending_review') {
      query += ' ORDER BY o.submitted_at ASC, o.id ASC';
    } else {
      query += ' ORDER BY o.updated_at DESC, o.id DESC';
    }

    const orders = db.prepare(query).all(...params);
    res.json({ orders });
  });

  shopkeeperOrdersRouter.get('/:orderId', (req, res, next) => {
    try {
      const order = loadFullOrder(db, Number(req.params.orderId));
      if (Number(order.shop_id) !== req.user!.shopId) {
        throw new AppError(403, 'Order does not belong to your shop');
      }
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperOrdersRouter.post('/:orderId/lock', (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = db.prepare('SELECT id, shop_id, locked_by_user_id, locked_at FROM orders WHERE id = ?').get(orderId) as
        | { id: number; shop_id: number; locked_by_user_id: number | null; locked_at: string | null }
        | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (order.shop_id !== req.user!.shopId) throw new AppError(403, 'Not your shop');

      db.prepare("UPDATE orders SET locked_by_user_id = ?, locked_at = datetime('now') WHERE id = ?").run(
        req.user!.id,
        orderId
      );
      res.json({ lockedBy: req.user!.id });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperOrdersRouter.post('/:orderId/review', (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const data = reviewOrderSchema.parse(req.body);
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown> | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (Number(order.shop_id) !== req.user!.shopId) throw new AppError(403, 'Order belongs to another shop');

      const currentStatus = String(order.status) as OrderStatus;
      if (currentStatus !== 'pending_review') {
        throw new AppError(409, `Order is already "${currentStatus}" and cannot be reviewed again.`);
      }

      const shop = db.prepare('SELECT payment_expiry_hours FROM shops WHERE id = ?').get(req.user!.shopId!) as {
        payment_expiry_hours: number;
      };
      const expiryHours = shop?.payment_expiry_hours ?? 24;

      withTransaction(db, () => {
        if (data.decision === 'reject') {
          assertValidTransition('pending_review', 'rejected');
          db.prepare(`
            UPDATE orders
            SET status = 'rejected', rejection_reason = ?, locked_by_user_id = NULL, updated_at = datetime('now')
            WHERE id = ?
          `).run(data.rejectionReason, orderId);

          db.prepare(`
            INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
            VALUES (?, 'pending_review', 'rejected', ?, ?)
          `).run(orderId, req.user!.id, `Rejected: ${data.rejectionReason}`);
        } else {
          assertValidTransition('pending_review', 'awaiting_payment');

          if (data.fileUpdates) {
            for (const upd of data.fileUpdates) {
              const fileRow = db
                .prepare('SELECT id FROM order_files WHERE id = ? AND order_id = ?')
                .get(upd.orderFileId, orderId);
              if (!fileRow) continue;

              if (upd.verifiedPagesOrSlides !== undefined) {
                db.prepare('UPDATE order_files SET verified_pages_or_slides = ? WHERE id = ?').run(
                  upd.verifiedPagesOrSlides,
                  upd.orderFileId
                );
              }
              db.prepare(`
                UPDATE print_configurations
                SET color_mode = COALESCE(?, color_mode),
                    print_sides = COALESCE(?, print_sides),
                    copies = COALESCE(?, copies),
                    paper_size = COALESCE(?, paper_size),
                    binding_type = COALESCE(?, binding_type),
                    confirmed_item_total_paise = COALESCE(?, confirmed_item_total_paise),
                    updated_at = datetime('now')
                WHERE order_file_id = ?
              `).run(
                upd.colorMode ?? null,
                upd.printSides ?? null,
                upd.copies ?? null,
                upd.paperSize ?? null,
                upd.bindingType ?? null,
                upd.confirmedItemTotalPaise ?? null,
                upd.orderFileId
              );
            }
          }

          db.prepare(`
            UPDATE orders
            SET status = 'awaiting_payment',
                final_total_paise = ?,
                price_adjustment_note = ?,
                accepted_at = datetime('now'),
                payment_expires_at = datetime('now', '+' || ? || ' hours'),
                locked_by_user_id = NULL,
                updated_at = datetime('now')
            WHERE id = ?
          `).run(data.finalTotalPaise, data.priceAdjustmentNote ?? null, expiryHours, orderId);

          const priceChanged = data.finalTotalPaise !== Number(order.estimated_total_paise);
          db.prepare(`
            INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
            VALUES (?, 'pending_review', 'awaiting_payment', ?, ?)
          `).run(
            orderId,
            req.user!.id,
            priceChanged
              ? `Accepted with final price ₹${(data.finalTotalPaise / 100).toFixed(2)} (${
                  data.priceAdjustmentNote || 'verified by shopkeeper'
                })`
              : `Accepted at ₹${(data.finalTotalPaise / 100).toFixed(2)}`
          );
        }
      });

      if (data.decision === 'reject') {
        notifications.notifyUser({
          userId: Number(order.student_id),
          orderId,
          type: 'order_rejected',
          title: `Order ${String(order.order_number)} Rejected`,
          message: `Reason: ${data.rejectionReason}. You can use "Clone & Fix" to correct and resubmit.`,
          sendEmail: true,
        });
      } else {
        notifications.notifyUser({
          userId: Number(order.student_id),
          orderId,
          type: 'order_accepted',
          title: `Order ${String(order.order_number)} Accepted — Pay ₹${(data.finalTotalPaise / 100).toFixed(2)}`,
          message: data.priceAdjustmentNote
            ? `Final price confirmed at ₹${(data.finalTotalPaise / 100).toFixed(2)}. Note: ${data.priceAdjustmentNote}`
            : `Final price confirmed at ₹${(data.finalTotalPaise / 100).toFixed(2)}. Complete payment to enter the print queue.`,
          sendEmail: true,
        });
      }

      res.json({ order: loadFullOrder(db, orderId) });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperOrdersRouter.post('/:orderId/status', (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const data = transitionStatusSchema.parse(req.body);
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown> | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (Number(order.shop_id) !== req.user!.shopId) throw new AppError(403, 'Order belongs to another shop');

      const currentStatus = String(order.status) as OrderStatus;

      // Optimistic concurrency & state transition validation
      if (data.status === 'ready_for_pickup' && currentStatus === 'completed' && data.undoCompletion) {
        // Guarded 30-minute undo window for accidental completion click
        const completedAt = order.completed_at ? new Date(String(order.completed_at) + 'Z').getTime() : 0;
        const minutesElapsed = (Date.now() - completedAt) / 60000;
        if (minutesElapsed > 30) {
          throw new AppError(409, 'Undo window (30 minutes) has expired; contact Admin to reopen if needed.');
        }
      }

      assertValidTransition(currentStatus, data.status);

      const updatedCount = withTransaction(db, () => {
        let sql = "UPDATE orders SET status = ?, updated_at = datetime('now')";
        if (data.status === 'printing') {
          sql += ", printing_started_at = datetime('now')";
        } else if (data.status === 'ready_for_pickup') {
          sql += ", ready_at = COALESCE(ready_at, datetime('now'))";
        } else if (data.status === 'completed') {
          sql += ", completed_at = datetime('now'), previous_status_before_complete = ?";
        }
        sql += ' WHERE id = ? AND status = ?';

        const stmt = db.prepare(sql);
        const result =
          data.status === 'completed'
            ? stmt.run(data.status, currentStatus, orderId, currentStatus)
            : stmt.run(data.status, orderId, currentStatus);

        if (result.changes === 0) {
          throw new AppError(
            409,
            'Order was already updated by another staff session. Refreshing queue.',
            'CONCURRENT_MODIFICATION'
          );
        }

        if (data.status === 'refund_pending') {
          db.prepare("UPDATE payments SET status = 'refund_pending', refund_reason = ?, updated_at = datetime('now') WHERE order_id = ? AND status = 'paid'").run(
            data.note ?? 'Shop unable to fulfill order after payment',
            orderId
          );
        }

        db.prepare(`
          INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
          VALUES (?, ?, ?, ?, ?)
        `).run(orderId, currentStatus, data.status, req.user!.id, data.note ?? `Updated to ${data.status}`);

        if (data.undoCompletion) {
          recordAuditLog(db, {
            actorUserId: req.user!.id,
            actorRole: 'shopkeeper',
            action: 'UNDO_ORDER_COMPLETION',
            targetType: 'order',
            targetId: orderId,
            reason: data.note ?? 'Accidental completion click undone',
          });
        }

        return result.changes;
      });

      if (updatedCount > 0) {
        if (data.status === 'printing') {
          notifications.notifyUser({
            userId: Number(order.student_id),
            orderId,
            type: 'order_printing',
            title: `Printing Started: ${String(order.order_number)}`,
            message: 'The shopkeeper has started printing your order.',
          });
        } else if (data.status === 'ready_for_pickup') {
          notifications.notifyUser({
            userId: Number(order.student_id),
            orderId,
            type: 'order_ready',
            title: `Ready for Pickup: ${String(order.order_number)}`,
            message: 'Your printouts are ready! Visit the Xerox counter and share your Name / Roll Number.',
            sendEmail: true,
          });
        } else if (data.status === 'completed') {
          notifications.notifyUser({
            userId: Number(order.student_id),
            orderId,
            type: 'order_completed',
            title: `Order Collected: ${String(order.order_number)}`,
            message: 'Marked as collected at the counter. Thank you!',
          });
        } else if (data.status === 'refund_pending') {
          notifications.notifyUser({
            userId: Number(order.student_id),
            orderId,
            type: 'refund_pending',
            title: `Refund Initiated: ${String(order.order_number)}`,
            message: data.note ?? 'Shop initiated a refund for your paid order.',
            sendEmail: true,
          });
        }
      }

      res.json({ order: loadFullOrder(db, orderId) });
    } catch (err) {
      next(err);
    }
  });

  return { studentOrdersRouter, shopkeeperOrdersRouter };
}

export function loadFullOrder(db: DatabaseSync, orderId: number): Record<string, unknown> {
  const order = db
    .prepare(`
      SELECT o.*, s.name AS shop_name, s.location_text AS shop_location, s.operational_status AS shop_status,
             sp.full_name AS student_name, sp.roll_number, sp.phone AS student_phone, sp.department,
             u.email AS student_email
      FROM orders o
      JOIN shops s ON s.id = o.shop_id
      JOIN users u ON u.id = o.student_id
      LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
      WHERE o.id = ?
    `)
    .get(orderId) as Record<string, unknown> | undefined;

  if (!order) {
    throw new AppError(404, 'Order not found');
  }

  const rawFiles = db
    .prepare(`
      SELECT f.*,
             pc.color_mode, pc.print_sides, pc.copies, pc.paper_size, pc.page_range,
             pc.binding_type, pc.slides_per_sheet, pc.photo_option, pc.file_notes,
             pc.estimated_unit_paise, pc.estimated_binding_paise,
             pc.estimated_item_total_paise, pc.confirmed_item_total_paise, pc.config_snapshot_json
      FROM order_files f
      LEFT JOIN print_configurations pc ON pc.order_file_id = f.id
      WHERE f.order_id = ?
      ORDER BY f.id ASC
    `)
    .all(orderId) as Array<Record<string, unknown>>;

  const files = rawFiles.map((f) => ({
    id: f.id,
    order_id: f.order_id,
    original_filename: f.original_filename,
    file_extension: f.file_extension,
    category: getFileCategory(String(f.file_extension)),
    mime_type: f.mime_type,
    file_size_bytes: f.file_size_bytes,
    storage_key: f.storage_key,
    converted_pdf_key: f.converted_pdf_key,
    hasConvertedPdf: Boolean(f.converted_pdf_key),
    detected_pages_or_slides: f.detected_pages_or_slides,
    verified_pages_or_slides: f.verified_pages_or_slides,
    analysis_status: f.analysis_status,
    analysis_note: f.analysis_note,
    files_purged_at: f.files_purged_at,
    previewData: f.preview_json ? JSON.parse(String(f.preview_json)) : {},
    config: {
      color_mode: f.color_mode,
      print_sides: f.print_sides,
      copies: f.copies,
      paper_size: f.paper_size,
      page_range: f.page_range,
      binding_type: f.binding_type,
      slides_per_sheet: f.slides_per_sheet,
      photo_option: f.photo_option,
      file_notes: f.file_notes,
      estimated_unit_paise: f.estimated_unit_paise,
      estimated_binding_paise: f.estimated_binding_paise,
      estimated_item_total_paise: f.estimated_item_total_paise,
      confirmed_item_total_paise: f.confirmed_item_total_paise,
    },
  }));

  const payments = db
    .prepare(`
      SELECT id, gateway, gateway_order_id, gateway_payment_id, amount_paise, currency,
             status, signature_verified, webhook_verified, failure_reason, refund_id, refund_reason,
             created_at, paid_at
      FROM payments
      WHERE order_id = ?
      ORDER BY id DESC
    `)
    .all(orderId);

  const history = db
    .prepare(`
      SELECT h.*, u.email AS changed_by_email, u.role AS changed_by_role
      FROM order_status_history h
      LEFT JOIN users u ON u.id = h.changed_by_user_id
      WHERE h.order_id = ?
      ORDER BY h.id ASC
    `)
    .all(orderId);

  // Queue position if currently paid_queued
  let queuePosition: number | null = null;
  if (order.status === 'paid_queued') {
    const pos = db
      .prepare(`
        SELECT COUNT(*) as ahead
        FROM orders
        WHERE shop_id = ? AND status = 'paid_queued'
          AND (paid_at < ? OR (paid_at = ? AND id <= ?))
      `)
      .get(order.shop_id as number, order.paid_at as string, order.paid_at as string, orderId) as { ahead: number };
    queuePosition = pos.ahead;
  }

  return {
    ...order,
    queuePosition,
    files,
    payments,
    history,
  };
}

