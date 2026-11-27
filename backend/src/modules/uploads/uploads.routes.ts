import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import type { DbClient } from '../../db/database.js';
import type { EnvConfig } from '../../config/env.js';
import type { StorageProvider } from '../../storage/storageProvider.js';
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
  db: DbClient,
  env: EnvConfig,
  storageProvider: StorageProvider,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth'],
  requireRole: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireRole']
): { uploadsRouter: Router; filesRouter: Router } {
  const tempUploadDir = path.join(os.tmpdir(), 'campus-print-uploads');
  fs.mkdirSync(tempUploadDir, { recursive: true });

  const diskTempStorage = multer.diskStorage({
    destination: (_req, _file, cb) => {
      fs.mkdirSync(tempUploadDir, { recursive: true });
      cb(null, tempUploadDir);
    },
    filename: (_req, file, cb) => {
      const ext = path.extname(file.originalname).toLowerCase().replace(/[^a-z0-9.]/g, '');
      const unique = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}${ext}`;
      cb(null, unique);
    },
  });

  const uploadsRouter = Router();

  uploadsRouter.post('/', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const settings = await db.queryOne<{ max_file_size_mb: number }>(
        'SELECT max_file_size_mb FROM platform_settings WHERE id = 1'
      );
      const maxMb = Number(settings?.max_file_size_mb ?? 25);

      const upload = multer({
        storage: diskTempStorage,
        limits: { fileSize: maxMb * 1024 * 1024, files: 1 },
      }).single('file');

      upload(req, res, async (multerErr) => {
        if (multerErr) {
          return next(multerErr);
        }
        if (!req.file) {
          return next(new AppError(400, 'Please choose a file to upload'));
        }

        const absTempPath = req.file.path;
        const cleanName = sanitizeDisplayFilename(req.file.originalname);
        const relKey = path.posix.join('staged', path.basename(absTempPath));
        const convTempDir = path.join(tempUploadDir, 'converted');
        let convertedLocalPath: string | null = null;

        try {
          const analysis = await analyzeUploadedFile({
            absoluteFilePath: absTempPath,
            tempWorkDir: convTempDir,
            originalFilename: cleanName,
            libreOfficePath: env.libreOfficePath,
          });
          convertedLocalPath = analysis.convertedPdfLocalPath;

          // Persist validated file(s) into private storage provider (S3/R2 or local private disk)
          await storageProvider.putFile(relKey, absTempPath, analysis.mimeType);

          let convertedPdfKey: string | null = null;
          if (convertedLocalPath && fs.existsSync(convertedLocalPath)) {
            convertedPdfKey = path.posix.join('converted', path.basename(convertedLocalPath));
            await storageProvider.putFile(convertedPdfKey, convertedLocalPath, 'application/pdf');
          }

          const duplicateStaged = await db.queryOne<{ id: number; original_filename: string }>(
            `
            SELECT id, original_filename
            FROM staged_uploads
            WHERE student_id = ? AND sha256_hash = ? AND expires_at > datetime('now')
            LIMIT 1
          `,
            [req.user!.id, analysis.sha256]
          );

          const stagedId = await db.insert(
            `
            INSERT INTO staged_uploads (
              student_id, original_filename, file_extension, mime_type, file_size_bytes,
              sha256_hash, storage_key, converted_pdf_key, detected_pages_or_slides,
              analysis_status, analysis_note, preview_json, expires_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now', '+24 hours'))
          `,
            [
              req.user!.id,
              cleanName,
              analysis.extension,
              analysis.mimeType,
              req.file.size,
              analysis.sha256,
              relKey,
              convertedPdfKey,
              analysis.detectedPagesOrSlides,
              analysis.analysisStatus,
              analysis.analysisNote,
              JSON.stringify(analysis.previewData),
            ]
          );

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
              hasConvertedPdf: Boolean(convertedPdfKey),
              previewData: analysis.previewData,
              duplicateWarning: duplicateStaged
                ? `Matches already uploaded file "${duplicateStaged.original_filename}". Keep both if intentional.`
                : null,
            },
          });
        } catch (err) {
          next(err);
        } finally {
          for (const tempFile of [absTempPath, convertedLocalPath]) {
            if (!tempFile) continue;
            try {
              if (fs.existsSync(tempFile)) fs.unlinkSync(tempFile);
            } catch {
              // Ignore temp cleanup failure
            }
          }
        }
      });
    } catch (err) {
      next(err);
    }
  });

  uploadsRouter.get('/staged', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const rows = await db.queryAll<Record<string, unknown>>(
        `
        SELECT id, original_filename, file_extension, mime_type, file_size_bytes,
               detected_pages_or_slides, analysis_status, analysis_note, converted_pdf_key, preview_json, created_at
        FROM staged_uploads
        WHERE student_id = ? AND expires_at > datetime('now')
        ORDER BY id DESC
      `,
        [req.user!.id]
      );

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
    } catch (err) {
      next(err);
    }
  });

  uploadsRouter.delete('/:stagedId', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const staged = await db.queryOne<{
        id: number;
        storage_key: string;
        converted_pdf_key: string | null;
      }>('SELECT id, storage_key, converted_pdf_key FROM staged_uploads WHERE id = ? AND student_id = ?', [
        Number(req.params.stagedId),
        req.user!.id,
      ]);

      if (!staged) {
        throw new AppError(404, 'Uploaded file not found');
      }

      await db.execute('DELETE FROM staged_uploads WHERE id = ?', [staged.id]);
      for (const rel of [staged.storage_key, staged.converted_pdf_key]) {
        if (rel) await storageProvider.deleteObject(rel);
      }

      res.json({ deleted: true });
    } catch (err) {
      next(err);
    }
  });

  uploadsRouter.get('/:stagedId/preview', requireAuth, requireRole('student'), async (req, res, next) => {
    try {
      const staged = await db.queryOne<Record<string, unknown>>(
        'SELECT * FROM staged_uploads WHERE id = ? AND student_id = ?',
        [Number(req.params.stagedId), req.user!.id]
      );

      if (!staged) {
        throw new AppError(404, 'Uploaded file not found');
      }

      if (req.query.raw === '1') {
        const useConverted = req.query.variant === 'converted' && staged.converted_pdf_key;
        const relKey = useConverted ? String(staged.converted_pdf_key) : String(staged.storage_key);

        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');
        res.setHeader('Content-Type', useConverted ? 'application/pdf' : String(staged.mime_type));
        res.setHeader('Content-Disposition', `inline; filename="${String(staged.original_filename)}"`);
        const ok = await storageProvider.streamToResponse(relKey, res);
        if (!ok && !res.headersSent) {
          throw new AppError(404, 'File content is no longer stored');
        }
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

  // Private Order File Access Router (Anti-IDOR verified)
  const filesRouter = Router();

  async function authorizeAndFetchOrderFile(req: import('express').Request, orderFileId: number) {
    const row = await db.queryOne<Record<string, unknown>>(
      `
      SELECT f.*, o.order_number, o.student_id, o.shop_id,
             sp.full_name AS student_name, sp.roll_number,
             pc.color_mode, pc.print_sides, pc.copies, pc.paper_size, pc.binding_type
      FROM order_files f
      JOIN orders o ON o.id = f.order_id
      LEFT JOIN student_profiles sp ON sp.user_id = o.student_id
      LEFT JOIN print_configurations pc ON pc.order_file_id = f.id
      WHERE f.id = ?
    `,
      [orderFileId]
    );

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
      const complaint = await db.queryOne<{ id: number }>(
        "SELECT id FROM complaints WHERE order_id = ? AND status IN ('open', 'in_review') LIMIT 1",
        [Number(row.order_id)]
      );
      if (!complaint) {
        throw new AppError(
          403,
          'Admins cannot inspect private student documents unless tied to an open/active complaint'
        );
      }
      await recordAuditLog(db, {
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

  filesRouter.get('/:orderFileId/preview', requireAuth, async (req, res, next) => {
    try {
      const row = await authorizeAndFetchOrderFile(req, Number(req.params.orderFileId));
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

  filesRouter.get('/:orderFileId/download', requireAuth, async (req, res, next) => {
    try {
      const row = await authorizeAndFetchOrderFile(req, Number(req.params.orderFileId));
      if (row.files_purged_at) {
        throw new AppError(410, 'Document files were automatically deleted after the retention period');
      }

      const wantConverted = req.query.variant === 'converted' && row.converted_pdf_key;
      const relKey = wantConverted ? String(row.converted_pdf_key) : String(row.storage_key);

      if (!(await storageProvider.exists(relKey))) {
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
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('Content-Type', wantConverted ? 'application/pdf' : String(row.mime_type));
      res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${downloadName}"`);
      await storageProvider.streamToResponse(relKey, res);
    } catch (err) {
      next(err);
    }
  });

  return { uploadsRouter, filesRouter };
}
