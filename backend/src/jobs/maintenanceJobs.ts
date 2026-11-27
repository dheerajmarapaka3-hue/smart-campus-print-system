import type { DbClient } from '../db/database.js';
import type { StorageProvider } from '../storage/storageProvider.js';
import type { NotificationService } from '../modules/notifications/notification.service.js';

export async function runMaintenancePass(
  db: DbClient,
  storageProvider: StorageProvider,
  notifications?: NotificationService
): Promise<{ expiredUnpaidOrders: number; purgedStagedUploads: number; purgedOrderFiles: number }> {
  // 1. Auto-expire stale awaiting_payment orders past payment_expires_at
  const expiredOrders = await db.queryAll<{ id: number; order_number: string; student_id: number }>(`
    SELECT id, order_number, student_id
    FROM orders
    WHERE status = 'awaiting_payment'
      AND payment_expires_at IS NOT NULL
      AND payment_expires_at <= datetime('now')
  `);

  for (const ord of expiredOrders) {
    await db.execute("UPDATE orders SET status = 'cancelled', updated_at = datetime('now') WHERE id = ?", [ord.id]);
    await db.execute(
      `
      INSERT INTO order_status_history (order_id, from_status, to_status, changed_by_user_id, note)
      VALUES (?, 'awaiting_payment', 'cancelled', NULL, 'Payment window expired automatically')
    `,
      [ord.id]
    );

    if (notifications) {
      await notifications.notifyUser({
        userId: ord.student_id,
        orderId: ord.id,
        type: 'order_expired',
        title: `Order ${ord.order_number} Expired`,
        message: 'Payment was not completed before the deadline, so this order was cancelled automatically.',
      });
    }
  }

  // 2. Purge expired staged uploads
  const expiredStaged = await db.queryAll<{
    id: number;
    storage_key: string;
    converted_pdf_key: string | null;
  }>("SELECT id, storage_key, converted_pdf_key FROM staged_uploads WHERE expires_at <= datetime('now')");

  for (const item of expiredStaged) {
    for (const rel of [item.storage_key, item.converted_pdf_key]) {
      if (!rel) continue;
      await storageProvider.deleteObject(rel).catch(() => {});
    }
    await db.execute('DELETE FROM staged_uploads WHERE id = ?', [item.id]);
  }

  // 3. Purge private document files for completed/rejected/cancelled/refunded orders past retention window
  const settings = await db.queryOne<{ default_retention_days: number }>(
    'SELECT default_retention_days FROM platform_settings WHERE id = 1'
  );
  const retentionDays = Number(settings?.default_retention_days ?? 14);

  const purgeableFiles = await db.queryAll<{
    id: number;
    storage_key: string;
    converted_pdf_key: string | null;
  }>(
    `
    SELECT f.id, f.storage_key, f.converted_pdf_key
    FROM order_files f
    JOIN orders o ON o.id = f.order_id
    WHERE f.files_purged_at IS NULL
      AND o.status IN ('completed', 'rejected', 'cancelled', 'refunded')
      AND o.updated_at <= datetime('now', '-' || ? || ' days')
  `,
    [retentionDays]
  );

  for (const file of purgeableFiles) {
    for (const rel of [file.storage_key, file.converted_pdf_key]) {
      if (!rel) continue;
      await storageProvider.deleteObject(rel).catch(() => {});
    }
    await db.execute("UPDATE order_files SET files_purged_at = datetime('now') WHERE id = ?", [file.id]);
  }

  return {
    expiredUnpaidOrders: expiredOrders.length,
    purgedStagedUploads: expiredStaged.length,
    purgedOrderFiles: purgeableFiles.length,
  };
}
