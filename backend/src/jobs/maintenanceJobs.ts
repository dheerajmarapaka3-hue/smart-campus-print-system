import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { EnvConfig } from '../config/env.js';
import type { NotificationService } from '../modules/notifications/notification.service.js';

export function runMaintenancePass(
  db: DatabaseSync,
  env: EnvConfig,
  notifications?: NotificationService
): { expiredUnpaidOrders: number; purgedStagedUploads: number; purgedOrderFiles: number } {
  // 1. Auto-expire stale awaiting_payment orders past payment_expires_at
  const expiredOrders = db
    .prepare(`
      SELECT id, order_number, student_id
      FROM orders
      WHERE status = 'awaiting_payment'
        AND payment_expires_at IS NOT NULL
        AND payment_expires_at <= datetime('now')
    `)
    .all() as Array<{ id: number; order_number: string; student_id: number }>;

  for (const ord of expiredOrders) {
    db.prepare("UPDATE orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?").run(ord.id);
    db.prepare(`
      INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
      VALUES (?, 'awaiting_payment', 'cancelled', NULL, 'Payment window expired automatically')
    `).run(ord.id);

    notifications?.notifyUser({
      userId: ord.student_id,
      orderId: ord.id,
      type: 'order_expired',
      title: `Order ${ord.order_number} Expired`,
      message: 'Payment was not completed before the deadline, so this order was cancelled automatically.',
    });
  }

  // 2. Purge expired staged uploads
  const expiredStaged = db
    .prepare("SELECT id, storage_key, converted_pdf_key FROM staged_uploads WHERE expires_at <= datetime('now')")
    .all() as Array<{ id: number; storage_key: string; converted_pdf_key: string | null }>;

  for (const item of expiredStaged) {
    for (const rel of [item.storage_key, item.converted_pdf_key]) {
      if (!rel) continue;
      const abs = path.resolve(env.storageRoot, rel);
      if (abs.startsWith(env.storageRoot) && fs.existsSync(abs)) {
        try {
          fs.unlinkSync(abs);
        } catch {
          // Ignore file delete lock
        }
      }
    }
    db.prepare('DELETE FROM staged_uploads WHERE id = ?').run(item.id);
  }

  // 3. Purge private document files for completed/rejected/cancelled/refunded orders past retention window
  const settings = db
    .prepare('SELECT default_retention_days FROM platform_settings WHERE id = 1')
    .get() as { default_retention_days: number } | undefined;
  const retentionDays = settings?.default_retention_days ?? 14;

  const purgeableFiles = db
    .prepare(`
      SELECT f.id, f.storage_key, f.converted_pdf_key
      FROM order_files f
      JOIN orders o ON o.id = f.order_id
      WHERE f.files_purged_at IS NULL
        AND o.status IN ('completed', 'rejected', 'cancelled', 'refunded')
        AND o.updated_at <= datetime('now', '-' || ? || ' days')
    `)
    .all(retentionDays) as Array<{ id: number; storage_key: string; converted_pdf_key: string | null }>;

  for (const file of purgeableFiles) {
    for (const rel of [file.storage_key, file.converted_pdf_key]) {
      if (!rel) continue;
      const abs = path.resolve(env.storageRoot, rel);
      if (abs.startsWith(env.storageRoot) && fs.existsSync(abs)) {
        try {
          fs.unlinkSync(abs);
        } catch {
          // Ignore
        }
      }
    }
    db.prepare("UPDATE order_files SET files_purged_at = datetime('now') WHERE id = ?").run(file.id);
  }

  return {
    expiredUnpaidOrders: expiredOrders.length,
    purgedStagedUploads: expiredStaged.length,
    purgedOrderFiles: purgeableFiles.length,
  };
}

