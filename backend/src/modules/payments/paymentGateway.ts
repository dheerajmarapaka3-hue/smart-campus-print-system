import crypto from 'node:crypto';
import type { EnvConfig } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';

export interface GatewayOrderResult {
  gateway: 'sandbox' | 'razorpay';
  gatewayOrderId: string;
  amountPaise: number;
  currency: string;
  publicKey: string | null;
}

export interface GatewayPaymentCheckResult {
  paid: boolean;
  gatewayPaymentId: string | null;
  status: 'paid' | 'pending' | 'failed';
}

export class PaymentGatewayAdapter {
  constructor(private readonly env: EnvConfig) {}

  get mode(): 'sandbox' | 'razorpay' {
    return this.env.paymentGateway;
  }

  async createOrder(params: {
    orderNumber: string;
    amountPaise: number;
    receiptKey: string;
  }): Promise<GatewayOrderResult> {
    if (this.env.paymentGateway === 'razorpay') {
      if (!this.env.razorpayKeyId || !this.env.razorpayKeySecret) {
        throw new AppError(500, 'Razorpay credentials are not configured in server environment');
      }
      const auth = Buffer.from(`${this.env.razorpayKeyId}:${this.env.razorpayKeySecret}`).toString('base64');
      const resp = await fetch('https://api.razorpay.com/v1/orders', {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: params.amountPaise,
          currency: 'INR',
          receipt: params.receiptKey,
          notes: { orderNumber: params.orderNumber },
        }),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new AppError(502, `Razorpay order creation failed: ${txt}`);
      }
      const json = (await resp.json()) as { id: string; amount: number; currency: string };
      return {
        gateway: 'razorpay',
        gatewayOrderId: json.id,
        amountPaise: json.amount,
        currency: json.currency,
        publicKey: this.env.razorpayKeyId,
      };
    }

    // Signed Local Sandbox Gateway
    const gatewayOrderId = `sbx_order_${crypto.randomBytes(8).toString('hex')}`;
    return {
      gateway: 'sandbox',
      gatewayOrderId,
      amountPaise: params.amountPaise,
      currency: 'INR',
      publicKey: null,
    };
  }

  signSandboxPayload(gatewayOrderId: string, gatewayPaymentId: string): string {
    return crypto
      .createHmac('sha256', this.env.paymentSandboxSecret)
      .update(`${gatewayOrderId}|${gatewayPaymentId}`)
      .digest('hex');
  }

  verifyCheckoutSignature(params: {
    gateway: 'sandbox' | 'razorpay';
    gatewayOrderId: string;
    gatewayPaymentId: string;
    signature: string;
  }): boolean {
    const secret =
      params.gateway === 'razorpay' ? this.env.razorpayKeySecret : this.env.paymentSandboxSecret;
    if (!secret || !params.signature) return false;

    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${params.gatewayOrderId}|${params.gatewayPaymentId}`)
      .digest('hex');

    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(params.signature, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  verifyWebhookSignature(gateway: 'sandbox' | 'razorpay', rawBody: string, signatureHeader: string): boolean {
    const secret =
      gateway === 'razorpay' ? this.env.razorpayWebhookSecret : this.env.paymentSandboxSecret;
    if (!secret || !signatureHeader) return false;

    const expected = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
    const a = Buffer.from(expected, 'utf8');
    const b = Buffer.from(signatureHeader, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  async checkOrderPaymentStatus(
    gateway: 'sandbox' | 'razorpay',
    gatewayOrderId: string
  ): Promise<GatewayPaymentCheckResult> {
    if (gateway === 'razorpay') {
      const auth = Buffer.from(`${this.env.razorpayKeyId}:${this.env.razorpayKeySecret}`).toString('base64');
      const resp = await fetch(`https://api.razorpay.com/v1/orders/${gatewayOrderId}/payments`, {
        headers: { Authorization: `Basic ${auth}` },
      });
      if (!resp.ok) {
        return { paid: false, gatewayPaymentId: null, status: 'pending' };
      }
      const data = (await resp.json()) as {
        items?: Array<{ id: string; status: string }>;
      };
      const captured = data.items?.find((item) => item.status === 'captured');
      if (captured) {
        return { paid: true, gatewayPaymentId: captured.id, status: 'paid' };
      }
      const failed = data.items?.find((item) => item.status === 'failed');
      return {
        paid: false,
        gatewayPaymentId: failed?.id ?? null,
        status: failed ? 'failed' : 'pending',
      };
    }

    return { paid: false, gatewayPaymentId: null, status: 'pending' };
  }

  async issueRefund(params: {
    gateway: 'sandbox' | 'razorpay';
    gatewayPaymentId: string;
    amountPaise: number;
    reason: string;
  }): Promise<{ refundId: string }> {
    if (params.gateway === 'razorpay') {
      const auth = Buffer.from(`${this.env.razorpayKeyId}:${this.env.razorpayKeySecret}`).toString('base64');
      const resp = await fetch(`https://api.razorpay.com/v1/payments/${params.gatewayPaymentId}/refund`, {
        method: 'POST',
        headers: {
          Authorization: `Basic ${auth}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          amount: params.amountPaise,
          notes: { reason: params.reason },
        }),
      });
      if (!resp.ok) {
        const txt = await resp.text();
        throw new AppError(502, `Razorpay refund failed: ${txt}`);
      }
      const data = (await resp.json()) as { id: string };
      return { refundId: data.id };
    }

    return { refundId: `sbx_rfnd_${crypto.randomBytes(6).toString('hex')}` };
  }
}

