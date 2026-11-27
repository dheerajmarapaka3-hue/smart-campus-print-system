import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { PDFDocument } from 'pdf-lib';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import type { Express } from 'express';
import { createDbClient, type DbClient } from '../src/db/database.js';
import { seedInitialData } from '../src/db/seed.js';
import { LocalStorageProvider } from '../src/storage/storageProvider.js';
import { createApp } from '../src/app.js';
import { loadEnv, type EnvConfig } from '../src/config/env.js';
import { runMaintenancePass } from '../src/jobs/maintenanceJobs.js';
import { PaymentGatewayAdapter } from '../src/modules/payments/paymentGateway.js';

let tempRoot: string;
let db: DbClient;
let storage: LocalStorageProvider;
let app: Express;
let env: EnvConfig;

let student1Token: string;
let student2Token: string;
let shopkeeperToken: string;
let adminToken: string;

async function makeSamplePdfBuffer(pagesCount = 3): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pagesCount; i += 1) {
    doc.addPage([595, 842]);
  }
  return Buffer.from(await doc.save());
}

async function makeSamplePptxBuffer(slidesCount = 5): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('ppt/presentation.xml', '<p:presentation/>');
  for (let i = 1; i <= slidesCount; i += 1) {
    zip.file(`ppt/slides/slide${i}.xml`, `<p:sld><a:t>Slide ${i} Content</a:t></p:sld>`);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

function makeSampleXlsxBuffer(): Buffer {
  const wb = XLSX.utils.book_new();
  const ws1 = XLSX.utils.aoa_to_sheet([
    ['RollNo', 'Name', 'Marks'],
    ['23E51A0501', 'Aarav', 95],
  ]);
  const ws2 = XLSX.utils.aoa_to_sheet([['HiddenKey', 'Val']]);
  XLSX.utils.book_append_sheet(wb, ws1, 'Results');
  XLSX.utils.book_append_sheet(wb, ws2, 'InternalHidden');
  wb.Workbook = { Sheets: [{ name: 'Results', Hidden: 0 }, { name: 'InternalHidden', Hidden: 1 }] };
  return Buffer.from(XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }));
}

function makeMinimalPngBuffer(width = 1000, height = 800): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const crc = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(0, 0);
    return Buffer.concat([len, body, c]);
  };
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    crc('IHDR', ihdr),
    crc('IEND', Buffer.alloc(0)),
  ]);
}

beforeAll(async () => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'campus-print-test-'));
  env = {
    port: 0,
    nodeEnv: 'test',
    frontendOrigin: 'http://localhost:5173',
    jwtSecret: 'test-jwt-secret-must-be-long-and-safe-32-chars',
    jwtExpiresIn: '1d',
    databaseUrl: '',
    databaseSsl: false,
    databasePath: path.join(tempRoot, 'test.db'),
    storageRoot: path.join(tempRoot, 'storage'),
    s3Bucket: '',
    s3Region: 'auto',
    s3Endpoint: '',
    s3AccessKeyId: '',
    s3SecretAccessKey: '',
    s3ForcePathStyle: true,
    libreOfficePath: 'soffice',
    paymentGateway: 'sandbox',
    paymentSandboxSecret: 'test-sandbox-secret-key-at-least-24',
    razorpayKeyId: '',
    razorpayKeySecret: '',
    razorpayWebhookSecret: '',
    smtpHost: '',
    smtpPort: 587,
    smtpUser: '',
    smtpPass: '',
    smtpFrom: 'test@local',
    seedDemoAccounts: true,
  };

  db = createDbClient({ databasePath: env.databasePath });
  await db.runMigrations();
  await seedInitialData(db, { seedDemoAccounts: true });
  storage = new LocalStorageProvider(env.storageRoot);
  app = createApp(db, env, storage).app;

  const login = async (email: string) => {
    const res = await request(app).post('/api/auth/login').send({ email, password: 'Password123!' });
    expect(res.status).toBe(200);
    return res.body.token as string;
  };

  student1Token = await login('student@hitam.org');
  student2Token = await login('student2@hitam.org');
  shopkeeperToken = await login('shop@hitam.org');
  adminToken = await login('admin@hitam.org');
});

afterAll(async () => {
  await db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('Smart Campus Print System — Full Pricing, API, Security, File & Payment Suite', () => {
  it('calculates ₹3/printed page and ₹40/binding accurately across single, double-sided, and multi-file orders', async () => {
    const uploadPdf = async (pages: number, name: string) => {
      const res = await request(app)
        .post('/api/uploads')
        .set('Authorization', `Bearer ${student1Token}`)
        .attach('file', await makeSamplePdfBuffer(pages), name);
      expect(res.status).toBe(201);
      return res.body.upload.id as number;
    };

    const id10 = await uploadPdf(10, '10pg.pdf');
    const id20 = await uploadPdf(20, '20pg.pdf');
    const id30 = await uploadPdf(30, '30pg.pdf');
    const id50 = await uploadPdf(50, '50pg.pdf');
    const id100 = await uploadPdf(100, '100pg.pdf');

    const estimate = async (
      items: Array<{ stagedUploadId: number; printSides?: string; bindingType: string; copies?: number }>
    ) => {
      const res = await request(app)
        .post('/api/orders/estimate')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          shopId: 1,
          items: items.map((it) => ({
            stagedUploadId: it.stagedUploadId,
            colorMode: 'bw',
            printSides: it.printSides ?? 'single',
            copies: it.copies ?? 1,
            paperSize: 'A4',
            bindingType: it.bindingType,
          })),
        });
      expect(res.status).toBe(200);
      return res.body;
    };

    // Required verification cases:
    // 10 pages, No binding = ₹30 (3000 paise)
    expect((await estimate([{ stagedUploadId: id10, bindingType: 'none' }])).estimatedTotalPaise).toBe(3000);
    // 20 pages, No binding = ₹60 (6000 paise) — including double-sided (charged per printed page, never halved/doubled)
    expect((await estimate([{ stagedUploadId: id20, printSides: 'single', bindingType: 'none' }])).estimatedTotalPaise).toBe(6000);
    expect((await estimate([{ stagedUploadId: id20, printSides: 'double', bindingType: 'none' }])).estimatedTotalPaise).toBe(6000);
    // 50 pages, No binding = ₹150 (15000 paise)
    expect((await estimate([{ stagedUploadId: id50, bindingType: 'none' }])).estimatedTotalPaise).toBe(15000);
    // 50 pages, Yes binding = ₹190 (19000 paise)
    expect((await estimate([{ stagedUploadId: id50, bindingType: 'spiral' }])).estimatedTotalPaise).toBe(19000);
    // 100 pages, Yes binding = ₹340 (34000 paise)
    expect((await estimate([{ stagedUploadId: id100, bindingType: 'spiral' }])).estimatedTotalPaise).toBe(34000);

    // Multi-file selective binding: File 1 (30 pages + binding) + File 2 (20 pages + NO binding) = 50*3 + 1*40 = ₹190
    const multi = await estimate([
      { stagedUploadId: id30, printSides: 'double', bindingType: 'spiral' },
      { stagedUploadId: id20, printSides: 'single', bindingType: 'none' },
    ]);
    expect(multi.totalPrintedPages).toBe(50);
    expect(multi.totalBindings).toBe(1);
    expect(multi.estimatedTotalPaise).toBe(19000);
  });

  it('rejects insecure production secrets and disables demo accounts in production config', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevJwt = process.env.JWT_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      process.env.JWT_SECRET = 'dev-change-this-secret-key';
      expect(() => loadEnv()).toThrow(/JWT_SECRET/);

      process.env.JWT_SECRET = 'a-very-strong-production-jwt-secret-key-over-32-chars';
      process.env.PAYMENT_SANDBOX_SECRET = 'a-strong-sandbox-secret-over-24-chars';
      process.env.SEED_DEMO_ACCOUNTS = 'true';
      const prodCfg = loadEnv();
      expect(prodCfg.seedDemoAccounts).toBe(false);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      process.env.JWT_SECRET = prevJwt;
    }
  });

  it('enforces registration validation and prevents duplicate roll numbers', async () => {
    const dupRoll = await request(app).post('/api/auth/register').send({
      email: 'newperson@hitam.org',
      password: 'Password123!',
      fullName: 'Duplicate Roll',
      rollNumber: '23E51A0501',
    });
    expect(dupRoll.status).toBe(409);

    const okReg = await request(app).post('/api/auth/register').send({
      email: 'fresh@hitam.org',
      password: 'Password123!',
      fullName: 'Fresh Student',
      rollNumber: '24E51A0599',
    });
    expect(okReg.status).toBe(201);
    expect(okReg.body.user.role).toBe('student');
  });

  it('validates real file headers, rejects disguised executables & encrypted PDFs, and analyzes PDF/PPTX/XLSX/PNG', async () => {
    const fakePdf = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', Buffer.from('MZ\x90\x00not-a-pdf'), 'malware.pdf');
    expect(fakePdf.status).toBe(400);
    expect(fakePdf.body.code).toBe('CORRUPTED_OR_INVALID_FILE');

    const encryptedStub = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF');
    const encRes = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', encryptedStub, 'aadhaar_locked.pdf');
    expect(encRes.status).toBe(400);

    const pdfBuf = await makeSamplePdfBuffer(3);
    const pdfUp = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pdfBuf, 'DSA_Assignment.pdf');
    expect(pdfUp.status).toBe(201);
    expect(pdfUp.body.upload.detectedPagesOrSlides).toBe(3);
    expect(pdfUp.body.upload.previewData.detectedPaper).toBe('A4');

    const pptBuf = await makeSamplePptxBuffer(5);
    const pptUp = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pptBuf, 'AI_Deck.pptx');
    expect(pptUp.status).toBe(201);
    expect(pptUp.body.upload.detectedPagesOrSlides).toBe(5);

    const xlsBuf = makeSampleXlsxBuffer();
    const xlsUp = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', xlsBuf, 'Marks.xlsx');
    expect(xlsUp.status).toBe(201);
    expect(xlsUp.body.upload.previewData.hiddenSheets).toContain('InternalHidden');

    const pngBuf = makeMinimalPngBuffer(200, 150);
    const pngUp = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pngBuf, 'lowres_photo.png');
    expect(pngUp.status).toBe(201);
    expect(pngUp.body.upload.previewData.lowResolution).toBe(true);
  });

  it('prevents IDOR access to staged uploads and submitted order files across students and admins', async () => {
    const pdfBuf = await makeSamplePdfBuffer(2);
    const up = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pdfBuf, 'Private_Resume.pdf');
    const stagedId = up.body.upload.id;

    const sneakStaged = await request(app)
      .get(`/api/uploads/${stagedId}/preview?raw=1`)
      .set('Authorization', `Bearer ${student2Token}`);
    expect(sneakStaged.status).toBe(404);

    const ordRes = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${student1Token}`)
      .send({
        shopId: 1,
        idempotencyKey: 'idor-check-key-001',
        items: [
          {
            stagedUploadId: stagedId,
            colorMode: 'bw',
            printSides: 'single',
            copies: 1,
            paperSize: 'A4',
            bindingType: 'none',
          },
        ],
      });
    expect(ordRes.status).toBe(201);
    const orderId = ordRes.body.order.id;
    const orderFileId = ordRes.body.order.files[0].id;

    const sneakOrder = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${student2Token}`);
    expect(sneakOrder.status).toBe(403);

    const sneakFile = await request(app)
      .get(`/api/files/${orderFileId}/download`)
      .set('Authorization', `Bearer ${student2Token}`);
    expect(sneakFile.status).toBe(403);

    const adminSneak = await request(app)
      .get(`/api/files/${orderFileId}/download`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminSneak.status).toBe(403);

    await request(app)
      .post('/api/complaints')
      .set('Authorization', `Bearer ${student1Token}`)
      .send({
        orderId,
        category: 'other',
        subject: 'Check file rendering',
        description: 'Please inspect my resume PDF formatting for review.',
      });

    const adminWithDispute = await request(app)
      .get(`/api/files/${orderFileId}/download`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminWithDispute.status).toBe(200);

    const logsRes = await request(app)
      .get('/api/admin/audit-logs')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(logsRes.body.logs.some((l: { action: string }) => l.action === 'ADMIN_DISPUTE_FILE_ACCESSED')).toBe(true);
  });

  it('enforces service availability toggles, shop pause state, and protects accepted orders via snapshots', async () => {
    const cat = await request(app).get('/api/shops/1/catalog').set('Authorization', `Bearer ${student1Token}`);
    const colorSvc = cat.body.services.find((s: { option_key: string }) => s.option_key === 'color');

    const toggleOff = await request(app)
      .put(`/api/shopkeeper/shop/services/${colorSvc.id}`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ isAvailable: false, unavailableReason: 'Color toner out of stock' });
    expect(toggleOff.status).toBe(200);

    const pdfBuf = await makeSamplePdfBuffer(4);
    const up = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pdfBuf, 'Color_Attempt.pdf');

    const blockedColor = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${student1Token}`)
      .send({
        shopId: 1,
        idempotencyKey: 'blocked-color-001',
        items: [
          {
            stagedUploadId: up.body.upload.id,
            colorMode: 'color',
            printSides: 'single',
            copies: 1,
            paperSize: 'A4',
            bindingType: 'none',
          },
        ],
      });
    expect(blockedColor.status).toBe(409);
    expect(blockedColor.body.code).toBe('SERVICE_UNAVAILABLE');

    const okBw = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${student1Token}`)
      .send({
        shopId: 1,
        idempotencyKey: 'ok-bw-001',
        items: [
          {
            stagedUploadId: up.body.upload.id,
            colorMode: 'bw',
            printSides: 'single',
            copies: 2,
            paperSize: 'A4',
            bindingType: 'none',
          },
        ],
      });
    expect(okBw.status).toBe(201);
    const orderId = okBw.body.order.id;
    const origEstimated = okBw.body.order.estimated_total_paise;
    expect(origEstimated).toBe(2400); // 4 pages * 2 copies * ₹3.00 = ₹24.00

    const accept = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/review`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({
        decision: 'accept',
        finalTotalPaise: origEstimated,
      });
    expect(accept.status).toBe(200);

    const bwRule = cat.body.pricingRules.find(
      (r: { color_mode: string; print_sides: string; paper_size: string }) =>
        r.color_mode === 'bw' && r.print_sides === 'single' && r.paper_size === 'A4'
    );
    await request(app)
      .put(`/api/shopkeeper/shop/pricing/${bwRule.id}`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ unitPricePaise: 400 });

    const fetchedAfterRateChange = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${student1Token}`);
    expect(fetchedAfterRateChange.body.order.final_total_paise).toBe(origEstimated);

    // Restore ₹3.00 rule and Color service
    await request(app)
      .put(`/api/shopkeeper/shop/pricing/${bwRule.id}`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ unitPricePaise: 300 });
    await request(app)
      .put(`/api/shopkeeper/shop/services/${colorSvc.id}`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ isAvailable: true });
    await request(app)
      .put('/api/shopkeeper/shop/status')
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ operationalStatus: 'paused' });

    const up2 = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pdfBuf, 'Paused_Test.pdf');

    const pausedSubmit = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${student1Token}`)
      .send({
        shopId: 1,
        idempotencyKey: 'paused-test-001',
        items: [
          {
            stagedUploadId: up2.body.upload.id,
            colorMode: 'bw',
            printSides: 'single',
            copies: 1,
            paperSize: 'A4',
            bindingType: 'none',
          },
        ],
      });
    expect(pausedSubmit.status).toBe(409);
    expect(pausedSubmit.body.code).toBe('SHOP_PAUSED');

    await request(app)
      .put('/api/shopkeeper/shop/status')
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ operationalStatus: 'accepting' });
  });

  it('enforces state machine, blocks forged payments, verifies cryptographic webhooks idempotently, and handles pickup & refunds', async () => {
    const pdfBuf = await makeSamplePdfBuffer(2);
    const up = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pdfBuf, 'Payment_Flow.pdf');

    const ord = await request(app)
      .post('/api/orders')
      .set('Authorization', `Bearer ${student1Token}`)
      .send({
        shopId: 1,
        idempotencyKey: 'pay-flow-001',
        items: [
          {
            stagedUploadId: up.body.upload.id,
            colorMode: 'bw',
            printSides: 'single',
            copies: 1,
            paperSize: 'A4',
            bindingType: 'none',
          },
        ],
      });
    const orderId = ord.body.order.id;
    expect(ord.body.order.estimated_total_paise).toBe(600); // 2 pages * ₹3 = ₹6

    await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/review`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ decision: 'accept', finalTotalPaise: 600 });

    const illegalPrint = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ status: 'printing' });
    expect(illegalPrint.status).toBe(409);

    const init = await request(app)
      .post(`/api/payments/orders/${orderId}/initiate`)
      .set('Authorization', `Bearer ${student1Token}`)
      .send({});
    expect(init.status).toBe(201);
    const gwOrderId = init.body.payment.gatewayOrderId;

    const forged = await request(app)
      .post('/api/payments/verify')
      .set('Authorization', `Bearer ${student1Token}`)
      .send({
        orderId,
        gatewayOrderId: gwOrderId,
        gatewayPaymentId: 'sbx_pay_forged',
        signature: '000000000000000000000000',
      });
    expect(forged.status).toBe(400);
    expect(forged.body.code).toBe('INVALID_PAYMENT_SIGNATURE');

    const gw = new PaymentGatewayAdapter(env);
    const webhookBodyObj = {
      event: 'payment.captured',
      gatewayOrderId: gwOrderId,
      gatewayPaymentId: 'sbx_pay_real_123',
    };
    const rawBody = JSON.stringify(webhookBodyObj);
    const webhookSig = crypto.createHmac('sha256', env.paymentSandboxSecret).update(rawBody).digest('hex');

    const hook1 = await request(app)
      .post('/api/payments/webhook/sandbox')
      .set('x-sandbox-signature', webhookSig)
      .send(webhookBodyObj);
    expect(hook1.status).toBe(200);

    const hook2 = await request(app)
      .post('/api/payments/webhook/sandbox')
      .set('x-sandbox-signature', webhookSig)
      .send(webhookBodyObj);
    expect(hook2.status).toBe(200);

    const toPrint = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ status: 'printing' });
    expect(toPrint.body.order.status).toBe('printing');

    const toReady = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ status: 'ready_for_pickup' });
    expect(toReady.body.order.status).toBe('ready_for_pickup');

    const toComplete = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ status: 'completed' });
    expect(toComplete.body.order.status).toBe('completed');

    const undoComplete = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ status: 'ready_for_pickup', undoCompletion: true });
    expect(undoComplete.body.order.status).toBe('ready_for_pickup');

    const refundRes = await request(app)
      .post(`/api/payments/orders/${orderId}/refund`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ reason: 'Water damaged bundle before pickup' });
    expect(refundRes.status).toBe(200);
    expect(refundRes.body.order.status).toBe('refunded');
    expect(gw.mode).toBe('sandbox');
  });

  it('runs maintenance cleanup for expired unpaid orders and expired staged uploads', async () => {
    const pdfBuf = await makeSamplePdfBuffer(1);
    const up = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pdfBuf, 'Expired_Draft.pdf');
    const stagedId = up.body.upload.id;

    await db.execute("UPDATE staged_uploads SET expires_at = datetime('now', '-1 hour') WHERE id = ?", [stagedId]);
    const stats = await runMaintenancePass(db, storage);
    expect(stats.purgedStagedUploads).toBeGreaterThanOrEqual(1);
  });
});
