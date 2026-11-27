import { Router } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import type { NotificationService } from './notification.service.js';

export function createNotificationRouter(
  db: DatabaseSync,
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

  router.get('/', requireAuth, (req, res) => {
    const items = db
      .prepare(`
        SELECT id, order_id, type, title, message, is_read, created_at
        FROM notifications
        WHERE user_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT 50
      `)
      .all(req.user!.id);

    const unread = db
      .prepare('SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0')
      .get(req.user!.id) as { count: number };

    res.json({ notifications: items, unreadCount: unread.count });
  });

  router.post('/:id/read', requireAuth, (req, res) => {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(
      Number(req.params.id),
      req.user!.id
    );
    res.json({ ok: true });
  });

  router.post('/read-all', requireAuth, (req, res) => {
    db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ? AND is_read = 0').run(req.user!.id);
    res.json({ ok: true });
  });

  return router;
}

