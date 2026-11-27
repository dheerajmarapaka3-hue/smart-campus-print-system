import crypto from 'node:crypto';
import path from 'node:path';
import dotenv from 'dotenv';

dotenv.config();

export interface EnvConfig {
  port: number;
  nodeEnv: string;
  frontendOrigin: string;
  jwtSecret: string;
  jwtExpiresIn: string;
  databaseUrl: string;
  databaseSsl: boolean;
  databasePath: string;
  storageRoot: string;
  s3Bucket: string;
  s3Region: string;
  s3Endpoint: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  s3ForcePathStyle: boolean;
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
  bootstrapAdminEmail: string;
  bootstrapAdminPassword: string;
  bootstrapShopkeeperEmail: string;
  bootstrapShopkeeperPassword: string;
}

export function loadEnv(): EnvConfig {
  const cwd = process.cwd();
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const isProd = nodeEnv === 'production';

  const rawJwtSecret = (process.env.JWT_SECRET ?? '').trim();
  const insecureDefaults = new Set([
    '',
    'dev-change-this-secret-key',
    'dev-change-this-to-a-long-random-secret-before-production',
    'replace-me-with-strong-secret',
  ]);

  if (isProd && (insecureDefaults.has(rawJwtSecret) || rawJwtSecret.length < 32)) {
    throw new Error(
      'FATAL SECURITY CONFIG: In production (NODE_ENV=production), JWT_SECRET must be set to a strong secret of at least 32 characters.'
    );
  }

  const rawSandboxSecret = (process.env.PAYMENT_SANDBOX_SECRET ?? '').trim();
  const paymentGateway = process.env.PAYMENT_GATEWAY === 'razorpay' ? 'razorpay' : 'sandbox';
  if (isProd && paymentGateway === 'sandbox' && (!rawSandboxSecret || rawSandboxSecret === 'dev-sandbox-webhook-signing-secret' || rawSandboxSecret.length < 24)) {
    throw new Error(
      'FATAL SECURITY CONFIG: In production sandbox mode, PAYMENT_SANDBOX_SECRET must be set to a strong secret of at least 24 characters.'
    );
  }

  // Never enable development demo accounts automatically in production
  const seedDemoAccounts = isProd
    ? false
    : (process.env.SEED_DEMO_ACCOUNTS ?? 'true').toLowerCase() === 'true';

  const databaseUrl = (process.env.DATABASE_URL ?? '').trim();
  const rawDbSsl = process.env.DATABASE_SSL?.trim().toLowerCase();
  const isInternalDb =
    databaseUrl.includes('.railway.internal') ||
    databaseUrl.includes('localhost') ||
    databaseUrl.includes('127.0.0.1') ||
    databaseUrl.includes('sslmode=disable');
  const databaseSsl =
    rawDbSsl === 'true' ? true : rawDbSsl === 'false' ? false : !isInternalDb;

  const parsedPort = Number(process.env.PORT || 4000);
  const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 4000;

  return {
    port,
    nodeEnv,
    frontendOrigin: process.env.FRONTEND_ORIGIN ?? 'http://localhost:5173',
    jwtSecret: rawJwtSecret || crypto.randomBytes(32).toString('hex'),
    jwtExpiresIn: process.env.JWT_EXPIRES_IN ?? '7d',
    databaseUrl,
    databaseSsl,
    databasePath: path.resolve(cwd, process.env.DATABASE_PATH ?? './data/campus_print.db'),
    storageRoot: path.resolve(cwd, process.env.STORAGE_ROOT ?? './storage/private'),
    s3Bucket: (process.env.S3_BUCKET ?? '').trim(),
    s3Region: (process.env.S3_REGION ?? 'auto').trim(),
    s3Endpoint: (process.env.S3_ENDPOINT ?? '').trim(),
    s3AccessKeyId: (process.env.S3_ACCESS_KEY_ID ?? '').trim(),
    s3SecretAccessKey: (process.env.S3_SECRET_ACCESS_KEY ?? '').trim(),
    s3ForcePathStyle: (process.env.S3_FORCE_PATH_STYLE ?? 'true').toLowerCase() === 'true',
    libreOfficePath: process.env.LIBREOFFICE_PATH ?? 'soffice',
    paymentGateway,
    paymentSandboxSecret: rawSandboxSecret || 'dev-sandbox-webhook-signing-secret',
    razorpayKeyId: (process.env.RAZORPAY_KEY_ID ?? '').trim(),
    razorpayKeySecret: (process.env.RAZORPAY_KEY_SECRET ?? '').trim(),
    razorpayWebhookSecret: (process.env.RAZORPAY_WEBHOOK_SECRET ?? '').trim(),
    smtpHost: (process.env.SMTP_HOST ?? '').trim(),
    smtpPort: Number(process.env.SMTP_PORT ?? 587),
    smtpUser: (process.env.SMTP_USER ?? '').trim(),
    smtpPass: (process.env.SMTP_PASS ?? '').trim(),
    smtpFrom: (process.env.SMTP_FROM ?? 'no-reply@campusprint.local').trim(),
    seedDemoAccounts,
    bootstrapAdminEmail: (process.env.BOOTSTRAP_ADMIN_EMAIL ?? '').trim().toLowerCase(),
    bootstrapAdminPassword: (process.env.BOOTSTRAP_ADMIN_PASSWORD ?? '').trim(),
    bootstrapShopkeeperEmail: (process.env.BOOTSTRAP_SHOPKEEPER_EMAIL ?? '').trim().toLowerCase(),
    bootstrapShopkeeperPassword: (process.env.BOOTSTRAP_SHOPKEEPER_PASSWORD ?? '').trim(),
  };
}
