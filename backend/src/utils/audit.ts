import type { DbQueryExecutor } from '../db/database.js';

export interface AuditEntryInput {
  actorUserId: number | null;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string | number;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export async function recordAuditLog(db: DbQueryExecutor, entry: AuditEntryInput): Promise<void> {
  await db.execute(
    `
    INSERT INTO audit_logs (actor_user_id, actor_role, action, target_type, target_id, reason, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `,
    [
      entry.actorUserId,
      entry.actorRole,
      entry.action,
      entry.targetType,
      String(entry.targetId),
      entry.reason ?? null,
      entry.metadata ? JSON.stringify(entry.metadata) : null,
    ]
  );
}
