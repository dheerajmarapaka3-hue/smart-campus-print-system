import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

export interface EnvConfig {
  port: number;
  nodeEnv: string;
  frontendOrigin: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  databasePath: string;
  storageRoot: string;
  libreOfficePath: string;
  paymentGateway: 'sandbox' | 'razorpay';
  paymentSandboxSecret: string;
  razorpayKeyId: string;
  razorpayKeySecret: string;
  razorpayWebhookSecret: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  smtpFrom: string;
  seedDemoAccounts: boolean;
}

export function loadEnv(): EnvConfig {
  const cwd = process.cwd();
  return {
    port: Number(process.env.PORT ?? 4000),
    nodeEnv: process.env.NODE_ENV ?? 'development',
    frontendOrigin: process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
    jwtSecret: process.env.JWT_SECRET ?? 'dev-change-this-secret-key',
    jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
    databasePath: path.resolve(cwd, process.env.DATABASE_PATH ?? './data/campus_print.db'),
    storageRoot: path.resolve(cwd, process.env.STORAGE_ROOT ?? './storage/private'),
    libreOfficePath: process.env.LIBREOFFICE_PATH ?? 'soffice',
    paymentGateway: process.env.PAYMENT_GATEWAY === 'razorpay' ? 'razorpay' : 'sandbox',
    paymentSandboxSecret: process.env.PAYMENT_SANDBOX_SECRET ?? 'dev-sandbox-webhook-signing-secret',
    razorpayKeyId: process.env.RAZORPAY_KEY_ID ?? '',
    razorpayKeySecret: process.env.RAZORPAY_KEY_SECRET ?? '',
    razorpayWebhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET ?? '',
    smtpHost: process.env.SMTP_HOST ?? '',
    smtpPort: Number(process.env.SMTP_PORT ?? 587),
    smtpUser: process.env.SMTP_USER ?? '',
    smtpPass: process.env.SMTP_PASS ?? '',
    smtpFrom: process.env.SMTP_FROM ?? 'no-reply@campusprint.local',
    seedDemoAccounts: (process.env.SEED_DEMO_ACCOUNTS ?? 'true').toLowerCase() === 'true',
  };
}

