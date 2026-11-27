import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import type { DatabaseSync } from 'node:sqlite';
import type { EnvConfig } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';
import { analyzeUploadedFile, getFileCategory } from './fileAnalyzer.js';
import { recordAuditLog } from '../../utils/audit.js';

function sanitizeDisplayFilename(name: string): string {
  return path
    .basename(name)
    .replace(/[^a-zA-Z0-9._ -]/g, '_')
    .slice(0, 120);
}

export function createUploadsRouter(
  db: DatabaseSync,
  env: EnvConfig,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): { uploadsRouter: Router; filesRouter: Router } {
  const stagedDir = path.join(env.storageRoot, 'staged');
  fs.mkdirSync(stagedDir, { recursive: true });

  const storage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(stagedDir, { recursive: true });
      cb(null, stagedDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '');
      const unique = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
      cb(null, unique);
    },
  });

  const uploadsRouter = Router();

  uploadsRouter.post('/', requireAuth, requireRole('student'), (req, res, next) => {
    const settings = db.prepare('SELECT max_file_size_mb FROM platform_settings WHERE id = 1').get() as
      | { max_file_size_mb: number }
      | undefined;
    const maxMb = settings?.max_file_size_mb ?? 25;

    const upload = multer({
      storage,
      limits: { fileSize: maxMb * 1024 * 1024, files: 1 },
    }).single('file');

    upload(req, res, async (multerErr) => {
      if (multerErr) {
        return next(multerErr);
      }
      if (!req.file) {
        return next(new AppError(400, 'Please choose a file to upload'));
      }

      const absPath = req.file.path;
      const relKey = path.posix.join('staged', path.basename(absPath));
      const cleanName = sanitizeDisplayFilename(req.file.originalname);

      try {
        const analysis = await analyzeUploadedFile({
          absoluteFilePath: absPath,
          storageRoot: env.storageRoot,
          originalFilename: cleanName,
          libreOfficePath: env.libreOfficePath,
        });

        const duplicateStaged = db
          .prepare(`
            SELECT id, original_filename
            FROM staged_uploads
            WHERE student_id = ? AND sha256_hash = ? AND expires_at > datetime('now')
            LIMIT 1
          `)
          .get(req.user!.id, analysis.sha256) as { id: number; original_filename: string } | undefined;

        const insertRes = db
          .prepare(`
            INSERT INTO staged_uploads (
              student_id, original_filename, file_extension, mime_type, file_size_bytes,
              sha256_hash, storage_key, converted_pdf_key, detected_pages_or_slides,
              analysis_status, analysis_note, preview_json, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+24 hours'))
          `)
          .run(
            req.user!.id,
            cleanName,
            analysis.extension,
            analysis.mimeType,
            req.file.size,
            analysis.sha256,
            relKey,
            analysis.convertedPdfKey,
            analysis.detectedPagesOrSlides,
            analysis.analysisStatus,
            analysis.analysisNote,
            JSON.stringify(analysis.previewData)
          );

        const stagedId = Number(insertRes.lastInsertRowid);
        res.status(201).json({
          upload: {
            id: stagedId,
            originalFilename: cleanName,
            extension: analysis.extension,
            category: analysis.category,
            mimeType: analysis.mimeType,
            fileSizeBytes: req.file.size,
            detectedPagesOrSlides: analysis.detectedPagesOrSlides,
            analysisStatus: analysis.analysisStatus,
            analysisNote: analysis.analysisNote,
            hasConvertedPdf: Boolean(analysis.convertedPdfKey),
            previewData: analysis.previewData,
            duplicateWarning: duplicateStaged
              ? `Matches already uploaded file "${duplicateStaged.original_filename}". Keep both if intentional.`
              : null,
          },
        });
      } catch (err) {
        // Delete rejected/invalid upload immediately so broken files do not pollute storage
        try {
          if (fs.existsSync(absPath)) fs.unlinkSync(absPath);
        } catch {
          // Ignore cleanup errors
        }
        next(err);
      }
    });
  });

  uploadsRouter.get('/staged', requireAuth, requireRole('student'), (req, res) => {
    const rows = db
      .prepare(`
        SELECT id, original_filename, file_extension, mime_type, file_size_bytes,
               detected_pages_or_slides, analysis_status, analysis_note, converted_pdf_key, preview_json, created_at
        FROM staged_uploads
        WHERE student_id = ? AND expires_at > datetime('now')
        ORDER BY id DESC
      `)
      .all(req.user!.id) as Array<Record<string, unknown>>;

    res.json({
      uploads: rows.map((r) => ({
        id: r.id,
        originalFilename: r.original_filename,
        extension: r.file_extension,
        category: getFileCategory(String(r.file_extension)),
        mimeType: r.mime_type,
        fileSizeBytes: r.file_size_bytes,
        detectedPagesOrSlides: r.detected_pages_or_slides,
        analysisStatus: r.analysis_status,
        analysisNote: r.analysis_note,
        hasConvertedPdf: Boolean(r.converted_pdf_key),
        previewData: r.preview_json ? JSON.parse(String(r.preview_json)) : {},
        createdAt: r.created_at,
      })),
    });
  });

  uploadsRouter.delete('/:stagedId', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const staged = db
        .prepare('SELECT id, storage_key, converted_pdf_key FROM staged_uploads WHERE id = ? AND student_id = ?')
        .get(Number(req.params.stagedId), req.user!.id) as
        | { id: number; storage_key: string; converted_pdf_key: string | null }
        | undefined;

      if (!staged) {
        throw new AppError(404, 'Uploaded file not found');
      }

      db.prepare('DELETE FROM staged_uploads WHERE id = ?').run(staged.id);
      for (const rel of [staged.storage_key, staged.converted_pdf_key]) {
        if (!rel) continue;
        const abs = path.resolve(env.storageRoot, rel);
        if (abs.startsWith(env.storageRoot) && fs.existsSync(abs)) {
          fs.unlinkSync(abs);
        }
      }

      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  uploadsRouter.get('/:stagedId/preview', requireAuth, requireRole('student'), (req, res, next) => {
    try {
      const staged = db
        .prepare('SELECT * FROM staged_uploads WHERE id = ? AND student_id = ?')
        .get(Number(req.params.stagedId), req.user!.id) as Record<string, unknown> | undefined;

      if (!staged) {
        throw new AppError(404, 'Uploaded file not found');
      }

      if (req.query.raw === '1') {
        const useConverted = req.query.variant === 'converted' && staged.converted_pdf_key;
        const relKey = useConverted ? String(staged.converted_pdf_key) : String(staged.storage_key);
        const abs = path.resolve(env.storageRoot, relKey);
        if (!abs.startsWith(env.storageRoot) || !fs.existsSync(abs)) {
          throw new AppError(404, 'File content is no longer stored');
        }
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Type', useConverted ? 'application/pdf' : String(staged.mime_type));
        res.setHeader('Content-Disposition', `inline; filename="${String(staged.original_filename)}"`);
        fs.createReadStream(abs).pipe(res);
        return;
      }

      res.json({
        id: staged.id,
        originalFilename: staged.original_filename,
        extension: staged.file_extension,
        category: getFileCategory(String(staged.file_extension)),
        detectedPagesOrSlides: staged.detected_pages_or_slides,
        analysisStatus: staged.analysis_status,
        analysisNote: staged.analysis_note,
        hasConvertedPdf: Boolean(staged.converted_pdf_key),
        previewData: staged.preview_json ? JSON.parse(String(staged.preview_json)) : {},
      });
    } catch (err) {
      next(err);
    }
  });

  // Private Order File Access Router (Anti-IDOR verified!)
  const filesRouter = Router();

  function authorizeAndFetchOrderFile(req: import('express').Request, orderFileId: number) {
    const row = db
      .prepare(`
        SELECT f.*, o.order_number, o.student_id, o.shop_id,
               sp.full_name AS student_name, sp.roll_number,
               pc.color_mode, pc.print_sides, pc.copies, pc.paper_size, pc.binding_type
        FROM order_files f
        JOIN orders o ON o.id = f.order_id
        LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
        LEFT JOIN print_configurations pc ON pc.order_file_id = f.id
        WHERE f.id = ?
      `)
      .get(orderFileId) as Record<string, unknown> | undefined;

    if (!row) {
      throw new AppError(404, 'Document not found');
    }

    const user = req.user!;
    if (user.role === 'student') {
      if (Number(row.student_id) !== user.id) {
        throw new AppError(403, 'You do not have permission to access another student’s file');
      }
    } else if (user.role === 'shopkeeper') {
      if (Number(row.shop_id) !== user.shopId) {
        throw new AppError(403, 'You can only access files for orders placed with your shop');
      }
    } else if (user.role === 'admin') {
      // Admin cannot casually browse private student files without an active linked complaint
      const complaint = db
        .prepare("SELECT id FROM complaints WHERE order_id = ? AND status IN ('open', 'in_review') LIMIT 1")
        .get(Number(row.order_id)) as { id: number } | undefined;
      if (!complaint) {
        throw new AppError(
          403,
          'Admins cannot inspect private student documents unless tied to an open/active complaint'
        );
      }
      recordAuditLog(db, {
        actorUserId: user.id,
        actorRole: 'admin',
        action: 'ADMIN_DISPUTE_FILE_ACCESSED',
        targetType: 'order_file',
        targetId: orderFileId,
        reason: `Active complaint #${complaint.id}`,
      });
    }

    return row;
  }

  filesRouter.get('/:orderFileId/preview', requireAuth, (req, res, next) => {
    try {
      const row = authorizeAndFetchOrderFile(req, Number(req.params.orderFileId));
      res.json({
        id: row.id,
        orderId: row.order_id,
        originalFilename: row.original_filename,
        extension: row.file_extension,
        category: getFileCategory(String(row.file_extension)),
        detectedPagesOrSlides: row.detected_pages_or_slides,
        verifiedPagesOrSlides: row.verified_pages_or_slides,
        analysisStatus: row.analysis_status,
        analysisNote: row.analysis_note,
        hasConvertedPdf: Boolean(row.converted_pdf_key),
        filesPurged: Boolean(row.files_purged_at),
        previewData: row.preview_json ? JSON.parse(String(row.preview_json)) : {},
      });
    } catch (err) {
      next(err);
    }
  });

  filesRouter.get('/:orderFileId/download', requireAuth, (req, res, next) => {
    try {
      const row = authorizeAndFetchOrderFile(req, Number(req.params.orderFileId));
      if (row.files_purged_at) {
        throw new AppError(410, 'Document files were automatically deleted after the retention period');
      }

      const wantConverted = req.query.variant === 'converted' && row.converted_pdf_key;
      const relKey = wantConverted ? String(row.converted_pdf_key) : String(row.storage_key);
      const absPath = path.resolve(env.storageRoot, relKey);
      if (!absPath.startsWith(env.storageRoot) || !fs.existsSync(absPath)) {
        throw new AppError(404, 'Stored document binary not found');
      }

      const inline = req.query.inline === '1';
      const baseExt = wantConverted ? 'pdf' : String(row.file_extension);
      const origBase = path.basename(String(row.original_filename), path.extname(String(row.original_filename)));
      const cleanStudent = String(row.student_name ?? 'Student').replace(/[^a-zA-Z0-9]/g, '_').slice(0, 20);
      const roll = String(row.roll_number ?? 'NA').replace(/[^a-zA-Z0-9]/g, '');
      const specTag = `${String(row.color_mode ?? 'bw').toUpperCase()}_${String(row.print_sides ?? 'single')}_${String(
        row.copies ?? 1
      )}x_${String(row.paper_size ?? 'A4')}`;
      const downloadName = `${String(row.order_number)}_${roll}_${cleanStudent}_${origBase}_${specTag}.${baseExt}`;

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', wantConverted ? 'application/pdf' : String(row.mime_type));
      res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${downloadName}"`);
      fs.createReadStream(absPath).pipe(res);
    } catch (err) {
      next(err);
    }
  });

  return { uploadsRouter, filesRouter };
}

