import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { EnvConfig } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import { withTransaction } from '../../db/database.js';
import { PaymentGatewayAdapter } from './paymentGateway.js';
import { assertValidTransition, type OrderStatus } from '../orders/stateMachine.js';
import { loadFullOrder } from '../orders/orders.routes.js';
import type { NotificationService } from '../notifications/notification.service.js';
import { recordAuditLog } from '../../utils/audit.js';

const initiateSchema = z.object({
  idempotencyKey: z.string().trim().min(6).max(100).optional(),
});

const verifySchema = z.object({
  orderId: z.number().int().positive(),
  gatewayOrderId: z.string().min(3),
  gatewayPaymentId: z.string().min(3),
  signature: z.string().min(10),
});

const failSchema = z.object({
  orderId: z.number().int().positive(),
  gatewayOrderId: z.string().min(3),
  reason: z.string().trim().max(250).optional(),
});

const sandboxSimulateSchema = z.object({
  orderId: z.number().int().positive(),
  gatewayOrderId: z.string().min(3),
  outcome: z.enum(['success', 'fail', 'deducted_delayed_webhook']).default('success'),
});

const refundSchema = z.object({
  reason: z.string().trim().min(3).max(300).default('Order cancelled/unfulfillable after payment'),
});

export function createPaymentsRouter(
  db: DatabaseSync,
  env: EnvConfig,
  notifications: NotificationService,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): Router {
  const router = Router();
  const gateway = new PaymentGatewayAdapter(env);

  function markOrderPaymentVerified(params: {
    orderId: number;
    gatewayOrderId: string;
    gatewayPaymentId: string;
    viaWebhook: boolean;
    actorUserId: number | null;
  }): { alreadyPaid: boolean; duplicatePaymentFlagged: boolean } {
    return withTransaction(db, () => {
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(params.orderId) as
        | Record<string, unknown>
        | undefined;
      if (!order) {
        throw new AppError(404, 'Order not found');
      }

      const currentStatus = String(order.status) as OrderStatus;
      const payment = db
        .prepare('SELECT * FROM payments WHERE gateway_order_id = ? AND order_id = ?')
        .get(params.gatewayOrderId, params.orderId) as Record<string, unknown> | undefined;

      if (!payment) {
        throw new AppError(404, 'Payment transaction record not found');
      }

      // Idempotency guard: if order already paid (e.g. duplicate webhook or double verification)
      if (['paid_queued', 'printing', 'ready_for_pickup', 'completed'].includes(currentStatus)) {
        const existingPaid = db
          .prepare("SELECT gateway_payment_id FROM payments WHERE order_id = ? AND status = 'paid' LIMIT 1")
          .get(params.orderId) as { gateway_payment_id: string } | undefined;

        if (existingPaid && existingPaid.gateway_payment_id !== params.gatewayPaymentId) {
          // A different second payment succeeded on an already-paid order -> flag for automatic refund!
          db.prepare(`
            UPDATE payments
            SET status = 'refund_pending',
                gateway_payment_id = ?,
                refund_reason = 'Duplicate payment detected for already paid order',
                updated_at = datetime('now')
            WHERE id = ?
          `).run(params.gatewayPaymentId, Number(payment.id));

          recordAuditLog(db, {
            actorUserId: params.actorUserId,
            actorRole: 'system',
            action: 'DUPLICATE_PAYMENT_DETECTED',
            targetType: 'order',
            targetId: params.orderId,
            reason: `Second payment ${params.gatewayPaymentId} received for already-paid order`,
          });

          return { alreadyPaid: true, duplicatePaymentFlagged: true };
        }

        if (params.viaWebhook && Number(payment.webhook_verified) !== 1) {
          db.prepare("UPDATE payments SET webhook_verified = 1, updated_at = datetime('now') WHERE id = ?").run(
            Number(payment.id)
          );
        }
        return { alreadyPaid: true, duplicatePaymentFlagged: false };
      }

      assertValidTransition(currentStatus, 'paid_queued');

      db.prepare(`
        UPDATE payments
        SET status = 'paid',
            gateway_payment_id = ?,
            signature_verified = CASE WHEN ? = 0 THEN 1 ELSE signature_verified END,
            webhook_verified = CASE WHEN ? = 1 THEN 1 ELSE webhook_verified END,
            paid_at = COALESCE(paid_at, datetime('now')),
            updated_at = datetime('now')
        WHERE id = ?
      `).run(params.gatewayPaymentId, params.viaWebhook ? 1 : 0, params.viaWebhook ? 1 : 0, Number(payment.id));

      db.prepare(`
        UPDATE orders
        SET status = 'paid_queued',
            paid_at = COALESCE(paid_at, datetime('now')),
            updated_at = datetime('now')
        WHERE id = ?
      `).run(params.orderId);

      db.prepare(`
        INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
        VALUES (?, ?, 'paid_queued', ?, ?)
      `).run(
        params.orderId,
        currentStatus,
        params.actorUserId,
        params.viaWebhook
          ? `Payment verified via webhook (${params.gatewayPaymentId})`
          : `Payment signature verified (${params.gatewayPaymentId})`
      );

      return { alreadyPaid: false, duplicatePaymentFlagged: false };
    });
  }

  function sendPostPaymentNotifications(orderId: number): void {
    const order = db.prepare('SELECT id, order_number, student_id, shop_id, final_total_paise FROM orders WHERE id = ?').get(orderId) as
      | { id: number; order_number: string; student_id: number; shop_id: number; final_total_paise: number }
      | undefined;
    if (!order) return;

    notifications.notifyUser({
      userId: order.student_id,
      orderId: order.id,
      type: 'payment_verified',
      title: `Payment Verified: ${order.order_number}`,
      message: `₹${(order.final_total_paise / 100).toFixed(2)} received. Your order is now in the printing queue.`,
    });

    notifications.notifyShopkeepers({
      shopId: order.shop_id,
      orderId: order.id,
      type: 'order_paid',
      title: `Paid & Ready to Print: ${order.order_number}`,
      message: `Payment verified (₹${(order.final_total_paise / 100).toFixed(2)}). Added to FIFO print queue.`,
    });
  }

  router.post('/orders/:orderId/initiate', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const body = initiateSchema.parse(req.body ?? {});

      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown> | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (Number(order.student_id) !== req.user!.id) throw new AppError(403, 'Not your order');

      const status = String(order.status) as OrderStatus;
      if (!['awaiting_payment', 'payment_processing'].includes(status)) {
        throw new AppError(
          409,
          `Payment is not available while order status is "${status}". Orders must be accepted by the shopkeeper first.`,
          'PAYMENT_NOT_ELIGIBLE'
        );
      }

      const amountPaise = Number(order.final_total_paise ?? order.estimated_total_paise);
      if (amountPaise <= 0) {
        throw new AppError(400, 'Order final amount must be greater than ₹0');
      }

      // Reuse an existing active unpaid payment attempt if still processing/created
      const activePayment = db
        .prepare("SELECT * FROM payments WHERE order_id = ? AND status IN ('created', 'processing') ORDER BY id DESC LIMIT 1")
        .get(orderId) as Record<string, unknown> | undefined;

      if (activePayment && Number(activePayment.amount_paise) === amountPaise) {
        if (status === 'awaiting_payment') {
          db.prepare("UPDATE orders SET status = 'payment_processing', updated_at = datetime('now') WHERE id = ?").run(
            orderId
          );
        }
        res.json({
          payment: {
            gateway: activePayment.gateway,
            gatewayOrderId: activePayment.gateway_order_id,
            amountPaise: activePayment.amount_paise,
            currency: activePayment.currency,
            publicKey: env.paymentGateway === 'razorpay' ? env.razorpayKeyId : null,
            orderNumber: order.order_number,
          },
        });
        return;
      }

      const idempKey = body.idempotencyKey ?? `pay_${orderId}_${Date.now()}`;
      const gwOrder = await gateway.createOrder({
        orderNumber: String(order.order_number),
        amountPaise,
        receiptKey: `${String(order.order_number)}_${idempKey}`.slice(0, 40),
      });

      withTransaction(db, () => {
        if (status === 'awaiting_payment') {
          assertValidTransition('awaiting_payment', 'payment_processing');
          db.prepare("UPDATE orders SET status = 'payment_processing', updated_at = datetime('now') WHERE id = ?").run(
            orderId
          );
          db.prepare(`
            INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
            VALUES (?, 'awaiting_payment', 'payment_processing', ?, 'Student initiated checkout')
          `).run(orderId, req.user!.id);
        }

        db.prepare(`
          INSERT INTO payments (order_id, gateway, gateway_order_id, amount_paise, currency, status, idempotency_key)
          VALUES (?, ?, ?, ?, ?, 'processing', ?)
        `).run(orderId, gwOrder.gateway, gwOrder.gatewayOrderId, gwOrder.amountPaise, gwOrder.currency, idempKey);
      });

      res.status(201).json({
        payment: {
          ...gwOrder,
          orderNumber: order.order_number,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Never trusts client success flags — requires cryptographic HMAC signature match!
  router.post('/verify', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const data = verifySchema.parse(req.body);
      const order = db.prepare('SELECT student_id FROM orders WHERE id = ?').get(data.orderId) as
        | { student_id: number }
        | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (order.student_id !== req.user!.id) throw new AppError(403, 'Not your order');

      const payment = db
        .prepare('SELECT gateway FROM payments WHERE gateway_order_id = ? AND order_id = ?')
        .get(data.gatewayOrderId, data.orderId) as { gateway: 'sandbox' | 'razorpay' } | undefined;

      if (!payment) throw new AppError(404, 'Payment session not found');

      const valid = gateway.verifyCheckoutSignature({
        gateway: payment.gateway,
        gatewayOrderId: data.gatewayOrderId,
        gatewayPaymentId: data.gatewayPaymentId,
        signature: data.signature,
      });

      if (!valid) {
        recordAuditLog(db, {
          actorUserId: req.user!.id,
          actorRole: 'student',
          action: 'INVALID_PAYMENT_SIGNATURE_ATTEMPT',
          targetType: 'order',
          targetId: data.orderId,
          reason: 'Client submitted unverified or forged payment signature',
        });
        throw new AppError(400, 'Payment cryptographic verification failed', 'INVALID_PAYMENT_SIGNATURE');
      }

      const result = markOrderPaymentVerified({
        orderId: data.orderId,
        gatewayOrderId: data.gatewayOrderId,
        gatewayPaymentId: data.gatewayPaymentId,
        viaWebhook: false,
        actorUserId: req.user!.id,
      });

      if (!result.alreadyPaid) {
        sendPostPaymentNotifications(data.orderId);
      }

      res.json({
        verified: true,
        duplicateFlagged: result.duplicatePaymentFlagged,
        order: loadFullOrder(db, data.orderId),
      });
    } catch (err) {
      next(err);
    }
  });

  router.post('/fail', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const data = failSchema.parse(req.body);
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(data.orderId) as Record<string, unknown> | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (Number(order.student_id) !== req.user!.id) throw new AppError(403, 'Not your order');

      withTransaction(db, () => {
        db.prepare(`
          UPDATE payments
          SET status = 'failed', failure_reason = ?, updated_at = datetime('now')
          WHERE gateway_order_id = ? AND order_id = ? AND status IN ('created', 'processing')
        `).run(data.reason ?? 'Cancelled or failed during checkout', data.gatewayOrderId, data.orderId);

        if (order.status === 'payment_processing') {
          assertValidTransition('payment_processing', 'awaiting_payment');
          db.prepare("UPDATE orders SET status = 'awaiting_payment', updated_at = datetime('now') WHERE id = ?").run(
            data.orderId
          );
          db.prepare(`
            INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
            VALUES (?, 'payment_processing', 'awaiting_payment', ?, ?)
          `).run(data.orderId, req.user!.id, data.reason ?? 'Payment did not complete — ready to retry');
        }
      });

      res.json({ order: loadFullOrder(db, data.orderId) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/orders/:orderId/reconcile', requireAuth, async (req, res, next) => {
    try {
      const orderId = Number(req.params.orderId);
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown> | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (req.user!.role === 'student' && Number(order.student_id) !== req.user!.id) {
        throw new AppError(403, 'Not your order');
      }

      const latest = db
        .prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY id DESC LIMIT 1')
        .get(orderId) as Record<string, unknown> | undefined;

      if (!latest) {
        res.json({ reconciled: false, order: loadFullOrder(db, orderId) });
        return;
      }

      if (latest.status === 'paid') {
        res.json({ reconciled: true, order: loadFullOrder(db, orderId) });
        return;
      }

      const check = await gateway.checkOrderPaymentStatus(
        latest.gateway as 'sandbox' | 'razorpay',
        String(latest.gateway_order_id)
      );

      if (check.paid && check.gatewayPaymentId) {
        const result = markOrderPaymentVerified({
          orderId,
          gatewayOrderId: String(latest.gateway_order_id),
          gatewayPaymentId: check.gatewayPaymentId,
          viaWebhook: false,
          actorUserId: req.user!.id,
        });
        if (!result.alreadyPaid) sendPostPaymentNotifications(orderId);
      }

      res.json({ reconciled: check.paid, gatewayStatus: check.status, order: loadFullOrder(db, orderId) });
    } catch (err) {
      next(err);
    }
  });

  // Sandbox Test Checkout endpoint (ONLY works when PAYMENT_GATEWAY=sandbox)
  router.post('/sandbox/complete', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      if (env.paymentGateway !== 'sandbox') {
        throw new AppError(403, 'Sandbox simulator is disabled in live Razorpay mode');
      }

      const data = sandboxSimulateSchema.parse(req.body);
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(data.orderId) as Record<string, unknown> | undefined;
      if (!order) throw new AppError(404, 'Order not found');
      if (Number(order.student_id) !== req.user!.id) throw new AppError(403, 'Not your order');

      if (data.outcome === 'fail') {
        db.prepare(`
          UPDATE payments SET status = 'failed', failure_reason = 'Simulated UPI decline (Sandbox)', updated_at = datetime('now')
          WHERE gateway_order_id = ? AND order_id = ?
        `).run(data.gatewayOrderId, data.orderId);

        if (order.status === 'payment_processing') {
          db.prepare("UPDATE orders SET status = 'awaiting_payment', updated_at = datetime('now') WHERE id = ?").run(
            data.orderId
          );
        }
        res.json({ outcome: 'failed', order: loadFullOrder(db, data.orderId) });
        return;
      }

      const gatewayPaymentId = `sbx_pay_${crypto.randomBytes(6).toString('hex')}`;
      const signature = gateway.signSandboxPayload(data.gatewayOrderId, gatewayPaymentId);

      if (data.outcome === 'deducted_delayed_webhook') {
        // Simulate money deducted at bank while browser dropped — background webhook fires 1.5s later!
        setTimeout(() => {
          try {
            const resHook = markOrderPaymentVerified({
              orderId: data.orderId,
              gatewayOrderId: data.gatewayOrderId,
              gatewayPaymentId,
              viaWebhook: true,
              actorUserId: null,
            });
            if (!resHook.alreadyPaid) sendPostPaymentNotifications(data.orderId);
          } catch (err) {
            console.error('[Sandbox Delayed Webhook Error]', err);
          }
        }, 1500);

        res.json({
          outcome: 'delayed_webhook_pending',
          message: 'Simulated bank debit succeeded while redirect dropped; backend webhook will reconcile within ~2 seconds.',
          order: loadFullOrder(db, data.orderId),
        });
        return;
      }

      // Return signed payload so client completes normal `/verify` cryptographic check
      res.json({
        outcome: 'signed',
        gatewayOrderId: data.gatewayOrderId,
        gatewayPaymentId,
        signature,
      });
    } catch (err) {
      next(err);
    }
  });

  // Gateway Webhooks (server-to-server, verified via raw body HMAC signature!)
  router.post('/webhook/:provider', (req, res, next) => {
    try {
      const provider = req.params.provider === 'razorpay' ? 'razorpay' : 'sandbox';
      const rawBody = (req as unknown as { rawBody?: string }).rawBody ?? JSON.stringify(req.body);
      const sigHeader =
        provider === 'razorpay'
          ? String(req.headers['x-razorpay-signature'] ?? '')
          : String(req.headers['x-sandbox-signature'] ?? '');

      if (!gateway.verifyWebhookSignature(provider, rawBody, sigHeader)) {
        throw new AppError(401, 'Invalid webhook signature');
      }

      const payload = req.body as Record<string, unknown>;
      const eventType = String(payload.event ?? '');

      if (eventType === 'payment.captured') {
        const entity = ((payload.payload as Record<string, unknown>)?.payment as Record<string, unknown>)?.entity as
          | Record<string, unknown>
          | undefined;
        const gwOrderId = String(entity?.order_id ?? payload.gatewayOrderId ?? '');
        const gwPayId = String(entity?.id ?? payload.gatewayPaymentId ?? '');

        const pmt = db.prepare('SELECT order_id FROM payments WHERE gateway_order_id = ?').get(gwOrderId) as
          | { order_id: number }
          | undefined;

        if (pmt && gwPayId) {
          const result = markOrderPaymentVerified({
            orderId: pmt.order_id,
            gatewayOrderId: gwOrderId,
            gatewayPaymentId: gwPayId,
            viaWebhook: true,
            actorUserId: null,
          });
          if (!result.alreadyPaid) sendPostPaymentNotifications(pmt.order_id);
        }
      }

      res.json({ received: true });
    } catch (err) {
      next(err);
    }
  });

  router.post(
    '/orders/:orderId/refund',
    requireAuth,
    requireRole('admin', 'shopkeeper'),
    async (req, res, next) => {
      try {
        const orderId = Number(req.params.orderId);
        const data = refundSchema.parse(req.body ?? {});
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<string, unknown> | undefined;
        if (!order) throw new AppError(404, 'Order not found');
        if (req.user!.role === 'shopkeeper' && Number(order.shop_id) !== req.user!.shopId) {
          throw new AppError(403, 'Order does not belong to your shop');
        }

        const currentStatus = String(order.status) as OrderStatus;
        if (!['paid_queued', 'printing', 'ready_for_pickup', 'refund_pending'].includes(currentStatus)) {
          throw new AppError(409, `Order in status "${currentStatus}" cannot be refunded`);
        }

        const paidRecord = db
          .prepare("SELECT * FROM payments WHERE order_id = ? AND status IN ('paid', 'refund_pending') ORDER BY id DESC LIMIT 1")
          .get(orderId) as Record<string, unknown> | undefined;

        if (!paidRecord || !paidRecord.gateway_payment_id) {
          throw new AppError(404, 'No verified payment record found to refund');
        }

        const refundRes = await gateway.issueRefund({
          gateway: paidRecord.gateway as 'sandbox' | 'razorpay',
          gatewayPaymentId: String(paidRecord.gateway_payment_id),
          amountPaise: Number(paidRecord.amount_paise),
          reason: data.reason,
        });

        withTransaction(db, () => {
          if (currentStatus !== 'refund_pending') {
            assertValidTransition(currentStatus, 'refund_pending');
          }
          assertValidTransition('refund_pending', 'refunded');

          db.prepare(`
            UPDATE payments
            SET status = 'refunded', refund_id = ?, refund_reason = ?, updated_at = datetime('now')
            WHERE id = ?
          `).run(refundRes.refundId, data.reason, Number(paidRecord.id));

          db.prepare("UPDATE orders SET status = 'refunded', updated_at = datetime('now') WHERE id = ?").run(orderId);
          db.prepare(`
            INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
            VALUES (?, ?, 'refunded', ?, ?)
          `).run(orderId, currentStatus, req.user!.id, `Refunded (${refundRes.refundId}): ${data.reason}`);

          recordAuditLog(db, {
            actorUserId: req.user!.id,
            actorRole: req.user!.role,
            action: 'ORDER_REFUNDED',
            targetType: 'order',
            targetId: orderId,
            reason: data.reason,
            metadata: { refundId: refundRes.refundId, amountPaise: paidRecord.amount_paise },
          });
        });

        notifications.notifyUser({
          userId: Number(order.student_id),
          orderId,
          type: 'order_refunded',
          title: `Refund Completed: ${String(order.order_number)}`,
          message: `₹${(Number(paidRecord.amount_paise) / 100).toFixed(2)} refunded (${refundRes.refundId}). Reason: ${data.reason}`,
          sendEmail: true,
        });

        res.json({ order: loadFullOrder(db, orderId) });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}

