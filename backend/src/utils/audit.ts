import type { DatabaseSync } from 'node:sqlite';

export interface AuditEntryInput {
  actorUserId: number | null;
  actorRole: string;
  action: string;
  targetType: string;
  targetId: string | number;
  reason?: string | null;
  metadata?: Record<string, unknown>;
}

export function recordAuditLog(db: DatabaseSync, entry: AuditEntryInput): void {
  db.prepare(`
    INSERT INTO audit_logs (actor_user_id, actor_role, action, target_type, target_id, reason, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(
    entry.actorUserId,
    entry.actorRole,
    entry.action,
    entry.targetType,
    String(entry.targetId),
    entry.reason ?? null,
    entry.metadata ? JSON.stringify(entry.metadata) : null
  );
}

