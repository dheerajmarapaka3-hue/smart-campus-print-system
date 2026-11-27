import { Router } from 'express';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { EnvConfig } from '../../config/env.js';
import { hashPassword, signAuthToken, verifyPassword } from '../../middleware/auth.js';
import { AppError } from '../../middleware/errorHandler.js';
import { withTransaction } from '../../db/database.js';
import { recordAuditLog } from '../../utils/audit.js';

const registerSchema = z.object({
  email: z.string().trim().email('Enter a valid email address').toLowerCase(),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
  fullName: z.string().trim().min(2, 'Full name is required').max(100),
  rollNumber: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9-]{6,20}$/, 'Roll number should be 6-20 letters/numbers (e.g. 23E51A0501)'),
  campusId: z.number().int().positive().optional(),
  phone: z
    .string()
    .trim()
    .regex(/^[0-9]{10}$/, 'Phone must be 10 digits')
    .optional()
    .or(z.literal('')),
  department: z.string().trim().max(50).optional(),
  yearOfStudy: z.string().trim().max(30).optional(),
});

const loginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1, 'Password is required'),
});

const updateProfileSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  phone: z
    .string()
    .trim()
    .regex(/^[0-9]{10}$/, 'Phone must be 10 digits')
    .optional()
    .or(z.literal('')),
  department: z.string().trim().max(50).optional(),
  yearOfStudy: z.string().trim().max(30).optional(),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(128),
});

export function createAuthRouter(
  db: DatabaseSync,
  env: EnvConfig,
  requireAuth: ReturnType<typeof import('../../middleware/auth.js').createAuthMiddleware>['requireAuth']
): Router {
  const router = Router();

  router.get('/campuses', (_req, res) => {
    const campuses = db
      .prepare('SELECT id, code, name, city FROM campuses WHERE is_active = 1 ORDER BY id ASC')
      .all();
    res.json({ campuses });
  });

  router.post('/register', (req, res, next) => {
    try {
      const settings = db
        .prepare('SELECT allow_self_registration FROM platform_settings WHERE id = 1')
        .get() as { allow_self_registration: number } | undefined;

      if (settings && settings.allow_self_registration !== 1) {
        throw new AppError(403, 'Student self-registration is currently disabled by administrator');
      }

      const data = registerSchema.parse(req.body);
      const existingEmail = db.prepare('SELECT id FROM users WHERE email = ?').get(data.email);
      if (existingEmail) {
        throw new AppError(409, 'An account with this email already exists', 'EMAIL_EXISTS');
      }

      const campus = data.campusId
        ? (db.prepare('SELECT id FROM campuses WHERE id = ? AND is_active = 1').get(data.campusId) as
          | { id: number }
          | undefined)
        : (db.prepare('SELECT id FROM campuses WHERE is_active = 1 ORDER BY id ASC LIMIT 1').get() as
          | { id: number }
          | undefined);

      if (!campus) {
        throw new AppError(400, 'Selected campus is not active');
      }

      const existingRoll = db
        .prepare('SELECT user_id FROM student_profiles WHERE campus_id = ? AND roll_number = ?')
        .get(campus.id, data.rollNumber);
      if (existingRoll) {
        throw new AppError(409, 'This roll number is already registered on this campus', 'ROLL_EXISTS');
      }

      const passwordHash = hashPassword(data.password);

      const created = withTransaction(db, () => {
        const userResult = db
          .prepare('INSERT INTO users (email, password_hash, role, is_active, email_verified) VALUES (?, ?, ?, 1, 1)')
          .run(data.email, passwordHash, 'student');
        const userId = Number(userResult.lastInsertRowid);

        db.prepare(`
          INSERT INTO student_profiles (user_id, campus_id, full_name, roll_number, phone, department, year_of_study)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
          userId,
          campus.id,
          data.fullName,
          data.rollNumber,
          data.phone || null,
          data.department || null,
          data.yearOfStudy || null
        );

        recordAuditLog(db, {
          actorUserId: userId,
          actorRole: 'student',
          action: 'STUDENT_REGISTERED',
          targetType: 'user',
          targetId: userId,
          metadata: { rollNumber: data.rollNumber, campusId: campus.id },
        });

        return userId;
      });

      const token = signAuthToken({ id: created, email: data.email, role: 'student' }, env);
      const userPayload = buildUserProfileResponse(db, created);
      res.status(201).json({ token, user: userPayload });
    } catch (err) {
      next(err);
    }
  });

  router.post('/login', (req, res, next) => {
    try {
      const data = loginSchema.parse(req.body);
      const user = db
        .prepare('SELECT id, email, password_hash, role, is_active FROM users WHERE email = ?')
        .get(data.email) as
        | { id: number; email: string; password_hash: string; role: 'student' | 'shopkeeper' | 'admin'; is_active: number }
        | undefined;

      if (!user || !verifyPassword(data.password, user.password_hash)) {
        throw new AppError(401, 'Invalid email or password', 'INVALID_CREDENTIALS');
      }
      if (user.is_active !== 1) {
        throw new AppError(403, 'This account has been deactivated. Contact the administrator.', 'ACCOUNT_DISABLED');
      }

      if (user.role === 'shopkeeper') {
        const sk = db
          .prepare('SELECT is_active FROM shopkeepers WHERE user_id = ?')
          .get(user.id) as { is_active: number } | undefined;
        if (!sk || sk.is_active !== 1) {
          throw new AppError(403, 'Shopkeeper access is currently disabled', 'SHOPKEEPER_DISABLED');
        }
      }

      const token = signAuthToken({ id: user.id, email: user.email, role: user.role }, env);
      const userPayload = buildUserProfileResponse(db, user.id);
      res.json({ token, user: userPayload });
    } catch (err) {
      next(err);
    }
  });

  router.get('/me', requireAuth, (req, res, next) => {
    try {
      const profile = buildUserProfileResponse(db, req.user!.id);
      res.json({ user: profile });
    } catch (err) {
      next(err);
    }
  });

  router.put('/profile', requireAuth, (req, res, next) => {
    try {
      if (req.user!.role !== 'student') {
        throw new AppError(403, 'Only student profiles can be updated through this endpoint');
      }
      const data = updateProfileSchema.parse(req.body);
      db.prepare(`
        UPDATE student_profiles
        SET full_name = ?, phone = ?, department = ?, year_of_study = ?, updated_at = datetime('now')
        WHERE user_id = ?
      `).run(data.fullName, data.phone || null, data.department || null, data.yearOfStudy || null, req.user!.id);

      const profile = buildUserProfileResponse(db, req.user!.id);
      res.json({ user: profile });
    } catch (err) {
      next(err);
    }
  });

  router.post('/change-password', requireAuth, (req, res, next) => {
    try {
      const data = changePasswordSchema.parse(req.body);
      const row = db.prepare('SELECT password_hash FROM users WHERE id = ?').get(req.user!.id) as
        | { password_hash: string }
        | undefined;
      if (!row || !verifyPassword(data.currentPassword, row.password_hash)) {
        throw new AppError(400, 'Current password is incorrect');
      }
      const newHash = hashPassword(data.newPassword);
      db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?").run(
        newHash,
        req.user!.id
      );
      res.json({ message: 'Password updated successfully' });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function buildUserProfileResponse(db: DatabaseSync, userId: number) {
  const user = db
    .prepare('SELECT id, email, role, is_active, created_at FROM users WHERE id = ?')
    .get(userId) as { id: number; email: string; role: string; is_active: number; created_at: string } | undefined;

  if (!user) {
    throw new AppError(404, 'User not found');
  }

  if (user.role === 'student') {
    const profile = db
      .prepare(`
        SELECT sp.campus_id, sp.full_name, sp.roll_number, sp.phone, sp.department, sp.year_of_study,
               c.name AS campus_name, c.code AS campus_code
        FROM student_profiles sp
        JOIN campuses c ON c.id = sp.campus_id
        WHERE sp.user_id = ?
      `)
      .get(userId) as Record<string, unknown> | undefined;

    return {
      ...user,
      fullName: profile?.full_name ?? user.email,
      rollNumber: profile?.roll_number ?? null,
      phone: profile?.phone ?? null,
      department: profile?.department ?? null,
      yearOfStudy: profile?.year_of_study ?? null,
      campusId: profile?.campus_id ?? null,
      campusName: profile?.campus_name ?? null,
      campusCode: profile?.campus_code ?? null,
    };
  }

  if (user.role === 'shopkeeper') {
    const sk = db
      .prepare(`
        SELECT sk.shop_id, sk.full_name, sk.staff_role, s.name AS shop_name, s.campus_id
        FROM shopkeepers sk
        JOIN shops s ON s.id = sk.shop_id
        WHERE sk.user_id = ?
      `)
      .get(userId) as Record<string, unknown> | undefined;

    return {
      ...user,
      fullName: sk?.full_name ?? user.email,
      shopId: sk?.shop_id ?? null,
      shopName: sk?.shop_name ?? null,
      staffRole: sk?.staff_role ?? 'staff',
      campusId: sk?.campus_id ?? null,
    };
  }

  return {
    ...user,
    fullName: 'Platform Administrator',
  };
}

