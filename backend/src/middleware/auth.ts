import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { DbClient } from '../db/database.js';
import type { EnvConfig } from '../config/env.js';
import { AppError } from './errorHandler.js';

export type UserRole = 'student' | 'shopkeeper' | 'admin';

export interface AuthUser {
  id: number;
  email: string;
  role: UserRole;
  shopId?: number;
  campusId?: number;
  fullName: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

export function hashPassword(plain: string): string {
  return bcrypt.hashSync(plain, 10);
}

export function verifyPassword(plain: string, hash: string): boolean {
  return bcrypt.compareSync(plain, hash);
}

export function signAuthToken(user: { id: number; email: string; role: UserRole }, env: EnvConfig): string {
  return jwt.sign(
    { sub: String(user.id), email: user.email, role: user.role },
    env.jwtSecret,
    { expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'] }
  );
}

export function createAuthMiddleware(db: DbClient, env: EnvConfig) {
  async function authenticateToken(token: string): Promise<AuthUser> {
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, env.jwtSecret) as jwt.JwtPayload;
    } catch {
      throw new AppError(401, 'Invalid or expired authentication token');
    }

    const userId = Number(payload.sub);
    if (!Number.isInteger(userId) || userId <= 0) {
      throw new AppError(401, 'Malformed authentication token');
    }

    const row = await db.queryOne<{
      id: number;
      email: string;
      role: UserRole;
      is_active: number;
    }>('SELECT id, email, role, is_active FROM users WHERE id = ?', [userId]);

    if (!row || Number(row.is_active) !== 1) {
      throw new AppError(401, 'Account not found or disabled');
    }

    const authUser: AuthUser = {
      id: row.id,
      email: row.email,
      role: row.role,
      fullName: row.email,
    };

    if (row.role === 'student') {
      const profile = await db.queryOne<{ full_name: string; campus_id: number }>(
        'SELECT full_name, campus_id FROM student_profiles WHERE user_id = ?',
        [row.id]
      );
      if (profile) {
        authUser.fullName = profile.full_name;
        authUser.campusId = profile.campus_id;
      }
    } else if (row.role === 'shopkeeper') {
      const sk = await db.queryOne<{ full_name: string; shop_id: number; is_active: number }>(
        'SELECT full_name, shop_id, is_active FROM shopkeepers WHERE user_id = ?',
        [row.id]
      );
      if (!sk || Number(sk.is_active) !== 1) {
        throw new AppError(403, 'Shopkeeper assignment is inactive');
      }
      authUser.fullName = sk.full_name;
      authUser.shopId = sk.shop_id;
    } else if (row.role === 'admin') {
      authUser.fullName = 'Platform Admin';
    }

    return authUser;
  }

  function requireAuth(req: Request, _res: Response, next: NextFunction): void {
    const header = req.headers.authorization;
    let token = '';
    if (header && header.startsWith('Bearer ')) {
      token = header.slice(7).trim();
    } else if (typeof req.query.token === 'string' && req.path === '/stream') {
      token = req.query.token;
    }

    if (!token) {
      return next(new AppError(401, 'Authentication required'));
    }

    authenticateToken(token)
      .then((user) => {
        req.user = user;
        next();
      })
      .catch(next);
  }

  function requireRole(...allowedRoles: UserRole[]) {
    return (req: Request, _res: Response, next: NextFunction): void => {
      if (!req.user) {
        return next(new AppError(401, 'Authentication required'));
      }
      if (!allowedRoles.includes(req.user.role)) {
        return next(new AppError(403, 'You do not have permission to access this resource'));
      }
      next();
    };
  }

  return { requireAuth, requireRole, authenticateToken };
}
