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
import { openDatabase, runMigrations, type SqliteDb } from '../src/db/database.js';
import { seedInitialData } from '../src/db/seed.js';
import { createApp } from '../src/app.js';
import type { EnvConfig } from '../src/config/env.js';
import { runMaintenancePass } from '../src/jobs/maintenanceJobs.js';
import { PaymentGatewayAdapter } from '../src/modules/payments/paymentGateway.js';

let tempRoot: string;
let db: SqliteDb;
let app: Express;
let env: EnvConfig;

let student1Token: string;
let student2Token: string;
let shopkeeperToken: string;
let adminToken: string;

async function makeSamplePdfBuffer(pagesCount = 3): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pagesCount; i += 1) {
    doc.addPage([595, 842]); // A4 points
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
  // Valid minimal PNG signature + IHDR + IDAT + IEND with custom width/height for dimension parser
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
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
    jwtSecret: 'test-jwt-secret-must-be-long-and-safe',
    jwtExpiresIn: '1d',
    databasePath: path.join(tempRoot, 'test.db'),
    storageRoot: path.join(tempRoot, 'storage'),
    libreOfficePath: 'soffice',
    paymentGateway: 'sandbox',
    paymentSandboxSecret: 'test-sandbox-secret-key',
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

  db = openDatabase(env.databasePath);
  runMigrations(db);
  seedInitialData(db, { seedDemoAccounts: true });
  app = createApp(db, env).app;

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

afterAll(() => {
  db.close();
  fs.rmSync(tempRoot, { recursive: true, force: true });
});

describe('Smart Campus Print System — End-to-End API, Security, File & Payment Suite', () => {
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
    // 1. Disguised executable pretending to be PDF
    const fakePdf = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', Buffer.from('MZ\x90\x00not-a-pdf'), 'malware.pdf');
    expect(fakePdf.status).toBe(400);
    expect(fakePdf.body.code).toBe('CORRUPTED_OR_INVALID_FILE');

    // 2. Encrypted PDF header check
    const encryptedStub = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Encrypt 2 0 R >>\nendobj\n%%EOF');
    const encRes = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', encryptedStub, 'aadhaar_locked.pdf');
    expect(encRes.status).toBe(400);

    // 3. Valid 3-page A4 PDF
    const pdfBuf = await makeSamplePdfBuffer(3);
    const pdfUp = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pdfBuf, 'DSA_Assignment.pdf');
    expect(pdfUp.status).toBe(201);
    expect(pdfUp.body.upload.detectedPagesOrSlides).toBe(3);
    expect(pdfUp.body.upload.previewData.detectedPaper).toBe('A4');

    // 4. Valid 5-slide PPTX
    const pptBuf = await makeSamplePptxBuffer(5);
    const pptUp = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', pptBuf, 'AI_Deck.pptx');
    expect(pptUp.status).toBe(201);
    expect(pptUp.body.upload.detectedPagesOrSlides).toBe(5);

    // 5. Valid XLSX with hidden sheet detection
    const xlsBuf = makeSampleXlsxBuffer();
    const xlsUp = await request(app)
      .post('/api/uploads')
      .set('Authorization', `Bearer ${student1Token}`)
      .attach('file', xlsBuf, 'Marks.xlsx');
    expect(xlsUp.status).toBe(201);
    expect(xlsUp.body.upload.previewData.hiddenSheets).toContain('InternalHidden');

    // 6. Low-res PNG check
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

    // Student 2 cannot preview Student 1's staged file
    const sneakStaged = await request(app)
      .get(`/api/uploads/${stagedId}/preview?raw=1`)
      .set('Authorization', `Bearer ${student2Token}`);
    expect(sneakStaged.status).toBe(404);

    // Submit order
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

    // Student 2 cannot view Order or download file
    const sneakOrder = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${student2Token}`);
    expect(sneakOrder.status).toBe(403);

    const sneakFile = await request(app)
      .get(`/api/files/${orderFileId}/download`)
      .set('Authorization', `Bearer ${student2Token}`);
    expect(sneakFile.status).toBe(403);

    // Admin CANNOT inspect private file without an active complaint
    const adminSneak = await request(app)
      .get(`/api/files/${orderFileId}/download`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminSneak.status).toBe(403);

    // Once student raises a complaint, Admin CAN inspect AND it writes an Audit Log entry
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

    // Disable Color printing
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

    // Attempt ordering disabled Color service -> 409 SERVICE_UNAVAILABLE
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

    // Switch to B&W and submit successfully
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

    // Duplicate idempotency submit returns existing order without duplicating
    const dupSubmit = await request(app)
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
    expect(dupSubmit.body.deduplicated).toBe(true);
    expect(dupSubmit.body.order.id).toBe(orderId);

    // Shopkeeper accepts at confirmed price
    const accept = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/review`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({
        decision: 'accept',
        finalTotalPaise: origEstimated,
      });
    expect(accept.status).toBe(200);
    expect(accept.body.order.status).toBe('awaiting_payment');

    // Shopkeeper changes B&W rate AND pauses shop; accepted order snapshot stays intact!
    const bwRule = cat.body.pricingRules.find(
      (r: { color_mode: string; print_sides: string; paper_size: string }) =>
        r.color_mode === 'bw' && r.print_sides === 'single' && r.paper_size === 'A4'
    );
    await request(app)
      .put(`/api/shopkeeper/shop/pricing/${bwRule.id}`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ unitPricePaise: 300 });

    const fetchedAfterRateChange = await request(app)
      .get(`/api/orders/${orderId}`)
      .set('Authorization', `Bearer ${student1Token}`);
    expect(fetchedAfterRateChange.body.order.final_total_paise).toBe(origEstimated);

    // Re-enable Color and ensure Pause blocks new orders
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

    // Restore Accepting status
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

    await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/review`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ decision: 'accept', finalTotalPaise: 500 });

    // Unpaid order CANNOT enter printing
    const illegalPrint = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ status: 'printing' });
    expect(illegalPrint.status).toBe(409);

    // Initiate checkout
    const init = await request(app)
      .post(`/api/payments/orders/${orderId}/initiate`)
      .set('Authorization', `Bearer ${student1Token}`)
      .send({});
    expect(init.status).toBe(201);
    const gwOrderId = init.body.payment.gatewayOrderId;

    // Forged signature must fail cleanly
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

    // Valid Sandbox Webhook verification (idempotent)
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

    // Repeat duplicate webhook stays idempotent
    const hook2 = await request(app)
      .post('/api/payments/webhook/sandbox')
      .set('x-sandbox-signature', webhookSig)
      .send(webhookBodyObj);
    expect(hook2.status).toBe(200);

    // Now Shopkeeper prints -> marks ready -> completes pickup -> tests Undo Completion!
    const toPrint = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ status: 'printing' });
    expect(toPrint.status).toBe(200);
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

    // Undo accidental completion within 30 minutes
    const undoComplete = await request(app)
      .post(`/api/shopkeeper/orders/${orderId}/status`)
      .set('Authorization', `Bearer ${shopkeeperToken}`)
      .send({ status: 'ready_for_pickup', undoCompletion: true });
    expect(undoComplete.body.order.status).toBe('ready_for_pickup');

    // Student cannot self-cancel after payment
    const selfCancel = await request(app)
      .post(`/api/orders/${orderId}/cancel`)
      .set('Authorization', `Bearer ${student1Token}`);
    expect(selfCancel.status).toBe(409);

    // Admin/Shopkeeper refund flow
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

    // Backdate expiry in DB to test maintenance worker cleanly
    db.prepare("UPDATE staged_uploads SET expires_at = datetime('now', '-1 hour') WHERE id = ?").run(stagedId);
    const stats = runMaintenancePass(db, env);
    expect(stats.purgedStagedUploads).toBeGreaterThanOrEqual(1);
  });
});
