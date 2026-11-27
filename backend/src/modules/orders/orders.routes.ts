import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { DbClient } from '../../db/database.js';
import type { StorageProvider } from '../../storage/storageProvider.js';
import { AppError } from '../../middleware/errorHandler.js';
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
  slidesPerSheet: z
    .number()
    .int()
    .refine((v) => [1, 2, 4, 6, 9].includes(v), {
      message: 'Slides per sheet must be 1, 2, 4, 6, or 9',
    })
    .default(1),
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
    rejectionReason: z
      .string()
      .trim()
      .min(5, 'Please provide a clear rejection reason for the student')
      .max(500),
  }),
]);

const transitionStatusSchema = z.object({
  status: z.enum(['printing', 'ready_for_pickup', 'completed', 'refund_pending']),
  note: z.string().trim().max(300).optional(),
  undoCompletion: z.boolean().optional(),
});

export function createOrdersRouter(
  db: DbClient,
  storageProvider: StorageProvider,
  notifications: NotificationService,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): { studentOrdersRouter: Router; shopkeeperOrdersRouter: Router } {
  const studentOrdersRouter = Router();

  studentOrdersRouter.post('/estimate', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const data = estimateSchema.parse(req.body);
      const shop = await db.queryOne('SELECT id FROM shops WHERE id = ? AND is_active = 1', [data.shopId]);
      if (!shop) throw new AppError(404, 'Shop not found');

      let totalPaise = 0;
      let totalPrintedPages = 0;
      let totalBindings = 0;
      const breakdown = [];

      for (const item of data.items) {
        const staged = await db.queryOne<Record<string, unknown>>(
          'SELECT * FROM staged_uploads WHERE id = ? AND student_id = ?',
          [item.stagedUploadId, req.user!.id]
        );
        if (!staged) {
          throw new AppError(404, `Uploaded file #${item.stagedUploadId} was not found or expired`);
        }

        const cat = getFileCategory(String(staged.file_extension));
        const pages = Number(staged.detected_pages_or_slides ?? 1);
        const calc = await calculateFilePrintPrice(db, data.shopId, pages, cat, item);
        totalPaise += calc.itemTotalPaise;
        totalPrintedPages += calc.totalPrintedPages;
        totalBindings += calc.bindingCount;

        breakdown.push({
          stagedUploadId: item.stagedUploadId,
          ...calc,
        });
      }

      res.json({ estimatedTotalPaise: totalPaise, totalPrintedPages, totalBindings, breakdown });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.post('/', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const data = createOrderSchema.parse(req.body);

      const duplicateOrder = await db.queryOne<{ id: number; order_number: string; status: string }>(
        'SELECT id, order_number, status FROM orders WHERE student_id = ? AND idempotency_key = ?',
        [req.user!.id, data.idempotencyKey]
      );
      if (duplicateOrder) {
        const full = await loadFullOrder(db, duplicateOrder.id);
        res.status(200).json({ order: full, deduplicated: true });
        return;
      }

      const settings = await db.queryOne<{ max_files_per_order: number }>(
        'SELECT max_files_per_order FROM platform_settings WHERE id = 1'
      );
      const maxFiles = Number(settings?.max_files_per_order ?? 20);
      if (data.items.length > maxFiles) {
        throw new AppError(400, `Maximum ${maxFiles} files allowed per order`);
      }

      const shop = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM shops WHERE id = ? AND is_active = 1',
        [data.shopId]
      );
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

      const seenUploadIds = new Set<number>();
      for (const item of data.items) {
        if (seenUploadIds.has(item.stagedUploadId)) {
          throw new AppError(400, 'Each uploaded file can only be attached once per order item');
        }
        seenUploadIds.add(item.stagedUploadId);
      }

      const pendingMoves: Array<{ oldKey: string; newKey: string; mimeType: string }> = [];

      const created = await db.transaction(async (tx) => {
        const stagedFiles: Array<{
          staged: Record<string, unknown>;
          item: z.infer<typeof itemConfigSchema>;
          calc: Awaited<ReturnType<typeof calculateFilePrintPrice>>;
        }> = [];

        let estimatedTotalPaise = 0;

        for (const item of data.items) {
          const staged = await tx.queryOne<Record<string, unknown>>(
            "SELECT * FROM staged_uploads WHERE id = ? AND student_id = ? AND expires_at > datetime('now')",
            [item.stagedUploadId, req.user!.id]
          );

          if (!staged) {
            throw new AppError(400, `Uploaded file #${item.stagedUploadId} expired or does not exist`);
          }

          await validateLiveShopAvailability(tx, data.shopId, item);

          const cat = getFileCategory(String(staged.file_extension));
          const detectedPages = Number(staged.detected_pages_or_slides ?? 1);
          const calc = await calculateFilePrintPrice(tx, data.shopId, detectedPages, cat, item);
          estimatedTotalPaise += calc.itemTotalPaise;

          stagedFiles.push({ staged, item, calc });
        }

        const tempOrderNum = `TMP-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
        const newOrderId = await tx.insert(
          `
          INSERT INTO orders (
            order_number, student_id, shop_id, status, estimated_total_paise,
            student_notes, deadline_note, idempotency_key
          ) VALUES (?, ?, ?, 'pending_review', ?, ?, ?, ?)
        `,
          [
            tempOrderNum,
            req.user!.id,
            data.shopId,
            estimatedTotalPaise,
            data.studentNotes ?? null,
            data.deadlineNote ?? null,
            data.idempotencyKey,
          ]
        );

        const humanOrderNumber = `HTM-${1000 + newOrderId}`;
        await tx.execute('UPDATE orders SET order_number = ? WHERE id = ?', [humanOrderNumber, newOrderId]);

        for (const { staged, item, calc } of stagedFiles) {
          const fileNameOnly = path.posix.basename(String(staged.storage_key));
          const newRelKey = path.posix.join('orders', String(newOrderId), fileNameOnly);
          pendingMoves.push({
            oldKey: String(staged.storage_key),
            newKey: newRelKey,
            mimeType: String(staged.mime_type),
          });

          const orderFileId = await tx.insert(
            `
            INSERT INTO order_files (
              order_id, original_filename, file_extension, mime_type, file_size_bytes,
              sha256_hash, storage_key, converted_pdf_key, preview_json,
              detected_pages_or_slides, analysis_status, analysis_note
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
            [
              newOrderId,
              staged.original_filename as string,
              staged.file_extension as string,
              staged.mime_type as string,
              Number(staged.file_size_bytes),
              staged.sha256_hash as string,
              newRelKey,
              (staged.converted_pdf_key as string | null) ?? null,
              (staged.preview_json as string | null) ?? null,
              (staged.detected_pages_or_slides as number | null) ?? null,
              staged.analysis_status as string,
              (staged.analysis_note as string | null) ?? null,
            ]
          );

          const snapshot = {
            ...item,
            pricing: calc,
            capturedAt: new Date().toISOString(),
          };

          await tx.execute(
            `
            INSERT INTO print_configurations (
              order_file_id, color_mode, print_sides, copies, paper_size, page_range,
              binding_type, slides_per_sheet, photo_option, file_notes,
              estimated_unit_paise, estimated_binding_paise, estimated_item_total_paise,
              config_snapshot_json
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `,
            [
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
              JSON.stringify(snapshot),
            ]
          );

          await tx.execute('DELETE FROM staged_uploads WHERE id = ?', [Number(staged.id)]);
        }

        await tx.execute(
          `
          INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
          VALUES (?, NULL, 'pending_review', ?, 'Order submitted by student')
        `,
          [newOrderId, req.user!.id]
        );

        return { newOrderId, humanOrderNumber, estimatedTotalPaise };
      });

      // Move binary files inside private storage provider after DB transaction succeeds
      for (const mv of pendingMoves) {
        await storageProvider.moveObject(mv.oldKey, mv.newKey, mv.mimeType);
      }

      await notifications.notifyUser({
        userId: req.user!.id,
        orderId: created.newOrderId,
        type: 'order_submitted',
        title: `Order ${created.humanOrderNumber} Submitted`,
        message: 'Your print order has been sent to the shopkeeper for file inspection and final price confirmation.',
      });

      await notifications.notifyShopkeepers({
        shopId: data.shopId,
        orderId: created.newOrderId,
        type: 'new_order',
        title: `New Order ${created.humanOrderNumber}`,
        message: `${req.user!.fullName} submitted ${data.items.length} file(s) — Est. ₹${(
          created.estimatedTotalPaise / 100
        ).toFixed(2)}.`,
      });

      const order = await loadFullOrder(db, created.newOrderId);
      res.status(201).json({ order });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.get('/', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const rows = await db.queryAll(
        `
        SELECT o.*, s.name AS shop_name,
               (SELECT COUNT(*) FROM order_files f WHERE f.order_id = o.id) AS file_count,
               (SELECT COALESCE(SUM(COALESCE(f.verified_pages_or_slides, f.detected_pages_or_slides, 1) * pc.copies), 0)
                FROM order_files f JOIN print_configurations pc ON pc.order_file_id = f.id
                WHERE f.order_id = o.id) AS total_pages
        FROM orders o
        JOIN shops s ON s.id = o.shop_id
        WHERE o.student_id = ?
        ORDER BY o.created_at DESC, o.id DESC
      `,
        [req.user!.id]
      );

      res.json({ orders: rows });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.get('/:orderId', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = await loadFullOrder(db, orderId);
      if (Number(order.student_id) !== req.user!.id) {
        throw new AppError(403, 'You do not have permission to view this order');
      }
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.post('/:orderId/cancel', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = await db.queryOne<Record<string, unknown>>('SELECT * FROM orders WHERE id = ?', [orderId]);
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

      await db.transaction(async (tx) => {
        assertValidTransition(currentStatus, 'cancelled');
        await tx.execute("UPDATE orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?", [
          orderId,
        ]);
        await tx.execute(
          `
          INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
          VALUES (?, ?, 'cancelled', ?, 'Cancelled by student before payment')
        `,
          [orderId, currentStatus, req.user!.id]
        );
      });

      await notifications.notifyShopkeepers({
        shopId: Number(order.shop_id),
        orderId,
        type: 'order_cancelled',
        title: `Order ${String(order.order_number)} Cancelled`,
        message: `${req.user!.fullName} cancelled order before payment.`,
      });

      res.json({ order: await loadFullOrder(db, orderId) });
    } catch (err) {
      next(err);
    }
  });

  studentOrdersRouter.post('/:orderId/clone', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = await loadFullOrder(db, orderId);
      if (Number(order.student_id) !== req.user!.id) {
        throw new AppError(403, 'You can only reorder your own orders');
      }

      const clonedItems: Array<Record<string, unknown>> = [];
      const warnings: string[] = [];

      const services = await db.queryAll<{
        category: string;
        option_key: string;
        is_available: number;
      }>('SELECT category, option_key, is_available FROM shop_services WHERE shop_id = ?', [
        Number(order.shop_id),
      ]);

      const isAvail = (cat: string, key: string) =>
        Number(services.find((s) => s.category === cat && s.option_key === key)?.is_available) === 1;

      const files = (order.files as Array<Record<string, unknown>>) ?? [];
      for (const file of files) {
        const srcKey = String(file.storage_key);
        if (file.files_purged_at || !(await storageProvider.exists(srcKey))) {
          warnings.push(`"${String(file.original_filename)}" was deleted after retention expiry — please re-upload it.`);
          continue;
        }

        const newName = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.${String(file.file_extension)}`;
        const destKey = path.posix.join('staged', newName);
        await storageProvider.copyObject(srcKey, destKey, String(file.mime_type));

        const stagedId = await db.insert(
          `
          INSERT INTO staged_uploads (
            student_id, original_filename, file_extension, mime_type, file_size_bytes,
            sha256_hash, storage_key, converted_pdf_key, detected_pages_or_slides,
            analysis_status, analysis_note, preview_json, expires_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+24 hours'))
        `,
          [
            req.user!.id,
            file.original_filename as string,
            file.file_extension as string,
            file.mime_type as string,
            Number(file.file_size_bytes),
            String(file.sha256_hash ?? ''),
            destKey,
            (file.converted_pdf_key as string | null) ?? null,
            (file.detected_pages_or_slides as number | null) ?? null,
            file.analysis_status as string,
            (file.analysis_note as string | null) ?? null,
            file.previewData ? JSON.stringify(file.previewData) : null,
          ]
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
            id: stagedId,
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

  shopkeeperOrdersRouter.get('/', async (req, res, next) => {
    try {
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

      if (statusFilter === 'paid_queued') {
        query += ' ORDER BY o.paid_at ASC, o.id ASC';
      } else if (statusFilter === 'pending_review') {
        query += ' ORDER BY o.submitted_at ASC, o.id ASC';
      } else {
        query += ' ORDER BY o.updated_at DESC, o.id DESC';
      }

      const orders = await db.queryAll(query, params);
      res.json({ orders });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperOrdersRouter.get('/:orderId', async (req, res, next) => {
    try {
      const order = await loadFullOrder(db, Number(req.params.orderId));
      if (Number(order.shop_id) !== req.user!.shopId) {
        throw new AppError(403, 'Order does not belong to your shop');
      }
      res.json({ order });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperOrdersRouter.post('/:orderId/lock', async (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = await db.queryOne<{ id: number; shop_id: number }>(
        'SELECT id, shop_id FROM orders WHERE id = ?',
        [orderId]
      );
      if (!order) throw new AppError(404, 'Order not found');
      if (order.shop_id !== req.user!.shopId) throw new AppError(403, 'Not your shop');

      await db.execute("UPDATE orders SET locked_by_user_id = ?, locked_at = datetime('now') WHERE id = ?", [
        req.user!.id,
        orderId,
      ]);
      res.json({ lockedBy: req.user!.id });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperOrdersRouter.post('/:orderId/review', async (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const data = reviewOrderSchema.parse(req.body);
      const order = await db.queryOne<Record<string, unknown>>('SELECT * FROM orders WHERE id = ?', [orderId]);
      if (!order) throw new AppError(404, 'Order not found');
      if (Number(order.shop_id) !== req.user!.shopId) throw new AppError(403, 'Order belongs to another shop');

      const currentStatus = String(order.status) as OrderStatus;
      if (currentStatus !== 'pending_review') {
        throw new AppError(409, `Order is already "${currentStatus}" and cannot be reviewed again.`);
      }

      const shop = await db.queryOne<{ payment_expiry_hours: number }>(
        'SELECT payment_expiry_hours FROM shops WHERE id = ?',
        [req.user!.shopId!]
      );
      const expiryHours = Number(shop?.payment_expiry_hours ?? 24);

      await db.transaction(async (tx) => {
        if (data.decision === 'reject') {
          assertValidTransition('pending_review', 'rejected');
          await tx.execute(
            `
            UPDATE orders
            SET status = 'rejected', rejection_reason = ?, locked_by_user_id = NULL, updated_at = datetime('now')
            WHERE id = ?
          `,
            [data.rejectionReason, orderId]
          );

          await tx.execute(
            `
            INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
            VALUES (?, 'pending_review', 'rejected', ?, ?)
          `,
            [orderId, req.user!.id, `Rejected: ${data.rejectionReason}`]
          );
        } else {
          assertValidTransition('pending_review', 'awaiting_payment');

          if (data.fileUpdates) {
            for (const upd of data.fileUpdates) {
              const fileRow = await tx.queryOne(
                'SELECT id FROM order_files WHERE id = ? AND order_id = ?',
                [upd.orderFileId, orderId]
              );
              if (!fileRow) continue;

              if (upd.verifiedPagesOrSlides !== undefined) {
                await tx.execute('UPDATE order_files SET verified_pages_or_slides = ? WHERE id = ?', [
                  upd.verifiedPagesOrSlides,
                  upd.orderFileId,
                ]);
              }
              await tx.execute(
                `
                UPDATE print_configurations
                SET color_mode = COALESCE(?, color_mode),
                    print_sides = COALESCE(?, print_sides),
                    copies = COALESCE(?, copies),
                    paper_size = COALESCE(?, paper_size),
                    binding_type = COALESCE(?, binding_type),
                    confirmed_item_total_paise = COALESCE(?, confirmed_item_total_paise),
                    updated_at = datetime('now')
                WHERE order_file_id = ?
              `,
                [
                  upd.colorMode ?? null,
                  upd.printSides ?? null,
                  upd.copies ?? null,
                  upd.paperSize ?? null,
                  upd.bindingType ?? null,
                  upd.confirmedItemTotalPaise ?? null,
                  upd.orderFileId,
                ]
              );
            }
          }

          await tx.execute(
            `
            UPDATE orders
            SET status = 'awaiting_payment',
                final_total_paise = ?,
                price_adjustment_note = ?,
                accepted_at = datetime('now'),
                payment_expires_at = datetime('now', '+' || ? || ' hours'),
                locked_by_user_id = NULL,
                updated_at = datetime('now')
            WHERE id = ?
          `,
            [data.finalTotalPaise, data.priceAdjustmentNote ?? null, expiryHours, orderId]
          );

          const priceChanged = data.finalTotalPaise !== Number(order.estimated_total_paise);
          await tx.execute(
            `
            INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
            VALUES (?, 'pending_review', 'awaiting_payment', ?, ?)
          `,
            [
              orderId,
              req.user!.id,
              priceChanged
                ? `Accepted with final price ₹${(data.finalTotalPaise / 100).toFixed(2)} (${
                    data.priceAdjustmentNote || 'verified by shopkeeper'
                  })`
                : `Accepted at ₹${(data.finalTotalPaise / 100).toFixed(2)}`,
            ]
          );
        }
      });

      if (data.decision === 'reject') {
        await notifications.notifyUser({
          userId: Number(order.student_id),
          orderId,
          type: 'order_rejected',
          title: `Order ${String(order.order_number)} Rejected`,
          message: `Reason: ${data.rejectionReason}. You can use "Clone & Fix" to correct and resubmit.`,
          sendEmail: true,
        });
      } else {
        await notifications.notifyUser({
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

      res.json({ order: await loadFullOrder(db, orderId) });
    } catch (err) {
      next(err);
    }
  });

  shopkeeperOrdersRouter.post('/:orderId/status', async (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const data = transitionStatusSchema.parse(req.body);
      const order = await db.queryOne<Record<string, unknown>>('SELECT * FROM orders WHERE id = ?', [orderId]);
      if (!order) throw new AppError(404, 'Order not found');
      if (Number(order.shop_id) !== req.user!.shopId) throw new AppError(403, 'Order belongs to another shop');

      const currentStatus = String(order.status) as OrderStatus;

      if (data.status === 'ready_for_pickup' && currentStatus === 'completed' && data.undoCompletion) {
        const completedAt = order.completed_at ? new Date(String(order.completed_at) + 'Z').getTime() : 0;
        const minutesElapsed = (Date.now() - completedAt) / 60000;
        if (minutesElapsed > 30) {
          throw new AppError(409, 'Undo window (30 minutes) has expired; contact Admin to reopen if needed.');
        }
      }

      assertValidTransition(currentStatus, data.status);

      const updatedCount = await db.transaction(async (tx) => {
        let sql = "UPDATE orders SET status = ?, updated_at = datetime('now')";
        const params: Array<string | number> = [data.status];

        if (data.status === 'printing') {
          sql += ", printing_started_at = datetime('now')";
        } else if (data.status === 'ready_for_pickup') {
          sql += ", ready_at = COALESCE(ready_at, datetime('now'))";
        } else if (data.status === 'completed') {
          sql += ", completed_at = datetime('now'), previous_status_before_complete = ?";
          params.push(currentStatus);
        }
        sql += ' WHERE id = ? AND status = ?';
        params.push(orderId, currentStatus);

        const result = await tx.execute(sql, params);

        if (result.changes === 0) {
          throw new AppError(
            409,
            'Order was already updated by another staff session. Refreshing queue.',
            'CONCURRENT_MODIFICATION'
          );
        }

        if (data.status === 'refund_pending') {
          await tx.execute(
            "UPDATE payments SET status = 'refund_pending', refund_reason = ?, updated_at = datetime('now') WHERE order_id = ? AND status = 'paid'",
            [data.note ?? 'Shop unable to fulfill order after payment', orderId]
          );
        }

        await tx.execute(
          `
          INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
          VALUES (?, ?, ?, ?, ?)
        `,
          [orderId, currentStatus, data.status, req.user!.id, data.note ?? `Updated to ${data.status}`]
        );

        if (data.undoCompletion) {
          await recordAuditLog(tx, {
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
          await notifications.notifyUser({
            userId: Number(order.student_id),
            orderId,
            type: 'order_printing',
            title: `Printing Started: ${String(order.order_number)}`,
            message: 'The shopkeeper has started printing your order.',
          });
        } else if (data.status === 'ready_for_pickup') {
          await notifications.notifyUser({
            userId: Number(order.student_id),
            orderId,
            type: 'order_ready',
            title: `Ready for Pickup: ${String(order.order_number)}`,
            message: 'Your printouts are ready! Visit the Xerox counter and share your Name / Roll Number.',
            sendEmail: true,
          });
        } else if (data.status === 'completed') {
          await notifications.notifyUser({
            userId: Number(order.student_id),
            orderId,
            type: 'order_completed',
            title: `Order Collected: ${String(order.order_number)}`,
            message: 'Marked as collected at the counter. Thank you!',
          });
        } else if (data.status === 'refund_pending') {
          await notifications.notifyUser({
            userId: Number(order.student_id),
            orderId,
            type: 'refund_pending',
            title: `Refund Initiated: ${String(order.order_number)}`,
            message: data.note ?? 'Shop initiated a refund for your paid order.',
            sendEmail: true,
          });
        }
      }

      res.json({ order: await loadFullOrder(db, orderId) });
    } catch (err) {
      next(err);
    }
  });

  return { studentOrdersRouter, shopkeeperOrdersRouter };
}

export async function loadFullOrder(db: DbClient, orderId: number): Promise<Record<string, unknown>> {
  const order = await db.queryOne<Record<string, unknown>>(
    `
    SELECT o.*, s.name AS shop_name, s.location_text AS shop_location, s.operational_status AS shop_status,
           sp.full_name AS student_name, sp.roll_number, sp.phone AS student_phone, sp.department,
           u.email AS student_email
    FROM orders o
    JOIN shops s ON s.id = o.shop_id
    JOIN users u ON u.id = o.student_id
    LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
    WHERE o.id = ?
  `,
    [orderId]
  );

  if (!order) {
    throw new AppError(404, 'Order not found');
  }

  const rawFiles = await db.queryAll<Record<string, unknown>>(
    `
    SELECT f.*,
           pc.color_mode, pc.print_sides, pc.copies, pc.paper_size, pc.page_range,
           pc.binding_type, pc.slides_per_sheet, pc.photo_option, pc.file_notes,
           pc.estimated_unit_paise, pc.estimated_binding_paise,
           pc.estimated_item_total_paise, pc.confirmed_item_total_paise, pc.config_snapshot_json
    FROM order_files f
    LEFT JOIN print_configurations pc ON pc.order_file_id = f.id
    WHERE f.order_id = ?
    ORDER BY f.id ASC
  `,
    [orderId]
  );

  const files = rawFiles.map((f) => ({
    id: f.id,
    order_id: f.order_id,
    original_filename: f.original_filename,
    file_extension: f.file_extension,
    category: getFileCategory(String(f.file_extension)),
    mime_type: f.mime_type,
    file_size_bytes: Number(f.file_size_bytes),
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

  const payments = await db.queryAll(
    `
    SELECT id, gateway, gateway_order_id, gateway_payment_id, amount_paise, currency,
           status, signature_verified, webhook_verified, failure_reason, refund_id, refund_reason,
           created_at, paid_at
    FROM payments
    WHERE order_id = ?
    ORDER BY id DESC
  `,
    [orderId]
  );

  const history = await db.queryAll(
    `
    SELECT h.*, u.email AS changed_by_email, u.role AS changed_by_role
    FROM order_status_history h
    LEFT JOIN users u ON u.id = h.changed_by_user_id
    WHERE h.order_id = ?
    ORDER BY h.id ASC
  `,
    [orderId]
  );

  let queuePosition: number | null = null;
  if (order.status === 'paid_queued') {
    const pos = await db.queryOne<{ ahead: number }>(
      `
      SELECT COUNT(*) as ahead
      FROM orders
      WHERE shop_id = ? AND status = 'paid_queued'
        AND (paid_at < ? OR (paid_at = ? AND id <= ?))
    `,
      [Number(order.shop_id), String(order.paid_at), String(order.paid_at), orderId]
    );
    queuePosition = Number(pos?.ahead ?? 1);
  }

  return {
    ...order,
    queuePosition,
    files,
    payments,
    history,
  };
}
