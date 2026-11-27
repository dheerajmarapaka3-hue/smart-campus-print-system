import type { Response } from 'express';
import nodemailer from 'nodemailer';
import type { DbClient } from '../../db/database.js';
import type { EnvConfig } from '../../config/env.js';

interface SseClient {
  userId: number;
  role: string;
  shopId?: number;
  res: Response;
}

export class NotificationService {
  private clients = new Set<SseClient>();
  private transporter: nodemailer.Transporter | null = null;

  constructor(private readonly db: DbClient, private readonly env: EnvConfig) {
    if (env.smtpHost && env.smtpUser && env.smtpPass) {
      this.transporter = nodemailer.createTransport({
        host: env.smtpHost,
        port: env.smtpPort,
        secure: env.smtpPort === 465,
        auth: { user: env.smtpUser, pass: env.smtpPass },
      });
    }
  }

  addClient(client: SseClient): () => void {
    this.clients.add(client);
    return () => {
      this.clients.delete(client);
    };
  }

  emitToUser(userId: number, eventName: string, payload: unknown): void {
    const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (client.userId === userId) {
        try {
          client.res.write(serialized);
        } catch {
          this.clients.delete(client);
        }
      }
    }
  }

  emitToShop(shopId: number, eventName: string, payload: unknown): void {
    const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (client.role === 'shopkeeper' && client.shopId === shopId) {
        try {
          client.res.write(serialized);
        } catch {
          this.clients.delete(client);
        }
      }
    }
  }

  emitToAllStudentsOnShop(eventName: string, payload: unknown): void {
    const serialized = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of this.clients) {
      if (client.role === 'student') {
        try {
          client.res.write(serialized);
        } catch {
          this.clients.delete(client);
        }
      }
    }
  }

  async notifyUser(params: {
    userId: number;
    orderId?: number | null;
    type: string;
    title: string;
    message: string;
    sendEmail?: boolean;
  }): Promise<number> {
    const notificationId = await this.db.insert(
      `
      INSERT INTO notifications (user_id, order_id, type, title, message, is_read)
      VALUES (?, ?, ?, ?, ?, 0)
    `,
      [params.userId, params.orderId ?? null, params.type, params.title, params.message]
    );

    const created = await this.db.queryOne(
      'SELECT id, user_id, order_id, type, title, message, is_read, created_at FROM notifications WHERE id = ?',
      [notificationId]
    );

    this.emitToUser(params.userId, 'notification', created);
    if (params.orderId) {
      this.emitToUser(params.userId, 'order_updated', { orderId: params.orderId, type: params.type });
    }

    if (params.sendEmail) {
      void this.dispatchEmailAsync(params.userId, params.title, params.message);
    }

    return notificationId;
  }

  async notifyShopkeepers(params: {
    shopId: number;
    orderId?: number | null;
    type: string;
    title: string;
    message: string;
  }): Promise<void> {
    const staff = await this.db.queryAll<{ user_id: number }>(
      'SELECT user_id FROM shopkeepers WHERE shop_id = ? AND is_active = 1',
      [params.shopId]
    );

    for (const member of staff) {
      await this.notifyUser({
        userId: member.user_id,
        orderId: params.orderId ?? null,
        type: params.type,
        title: params.title,
        message: params.message,
      });
    }

    this.emitToShop(params.shopId, 'shop_order_event', {
      orderId: params.orderId ?? null,
      type: params.type,
      title: params.title,
    });
  }

  private async dispatchEmailAsync(userId: number, subject: string, body: string): Promise<void> {
    try {
      const user = await this.db.queryOne<{ email: string }>('SELECT email FROM users WHERE id = ?', [userId]);
      if (!user) return;

      if (!this.transporter) {
        if (this.env.nodeEnv !== 'test') {
          console.log(`[Email Fallback Log] To: ${user.email} | Subject: ${subject}`);
        }
        return;
      }

      await this.transporter.sendMail({
        from: this.env.smtpFrom,
        to: user.email,
        subject: `[HITAM Campus Print] ${subject}`,
        text: body,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn('[Email Delivery Warning] Non-blocking email error:', message);
    }
  }
}
