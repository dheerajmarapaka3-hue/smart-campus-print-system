import { Router } from 'express';
import type { DbClient } from '../../db/database.js';
import type { NotificationService } from './notification.service.js';

export function createNotificationRouter(
  db: DbClient,
  notifications: NotificationService,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth']
): Router {
  const router = Router();

  router.get('/stream', requireAuth, (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true })}\n\n`);

    const remove = notifications.addClient({
      userId: req.user!.id,
      role: req.user!.role,
      shopId: req.user!.shopId,
      res,
    });

    const heartbeat = setInterval(() => {
      try {
        res.write(': heartbeat\n\n');
      } catch {
        clearInterval(heartbeat);
        remove();
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(heartbeat);
      remove();
    });
  });

  router.get('/', requireAuth, async (req, res, next) => {
    try {
      const items = await db.queryAll(
        `
        SELECT id, order_id, type, title, message, is_read, created_at
        FROM notifications
        WHERE user_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 50
      `,
        [req.user!.id]
      );

      const unread = await db.queryOne<{ count: number }>(
        'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0',
        [req.user!.id]
      );

      res.json({ notifications: items, unreadCount: Number(unread?.count ?? 0) });
    } catch (err) {
      next(err);
    }
  });

  router.post('/:id/read', requireAuth, async (req, res, next) => {
    try {
      await db.execute('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?', [
        Number(req.params.id),
        req.user!.id,
      ]);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  router.post('/read-all', requireAuth, async (req, res, next) => {
    try {
      await db.execute('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0', [
        req.user!.id,
      ]);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
