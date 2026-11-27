import fs from 'node:fs';
import path from 'node:path';
import type { Response } from 'express';
import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import type { Readable } from 'node:stream';
import type { EnvConfig } from '../config/env.js';
import { AppError } from '../middleware/errorHandler.js';

export interface StorageProvider {
  readonly kind: 'local' | 's3';
  putBuffer(key: string, buffer: Buffer, contentType: string): Promise<void>;
  putFile(key: string, localFilePath: string, contentType: string): Promise<void>;
  getBuffer(key: string): Promise<Buffer>;
  streamToResponse(key: string, res: Response): Promise<boolean>;
  moveObject(oldKey: string, newKey: string, contentType: string): Promise<void>;
  copyObject(srcKey: string, destKey: string, contentType: string): Promise<void>;
  deleteObject(key: string): Promise<void>;
  exists(key: string): Promise<boolean>;
}

function normalizeKey(key: string): string {
  return key.replace(/\\/g, '/').replace(/^\/+/, '');
}

export class LocalStorageProvider implements StorageProvider {
  public readonly kind = 'local' as const;

  constructor(private readonly storageRoot: string) {
    fs.mkdirSync(this.storageRoot, { recursive: true });
  }

  private resolveSafe(key: string): string {
    const clean = normalizeKey(key);
    const abs = path.resolve(this.storageRoot, clean);
    const rootResolved = path.resolve(this.storageRoot);
    if (!abs.startsWith(rootResolved)) {
      throw new AppError(400, 'Invalid storage key path');
    }
    return abs;
  }

  async putBuffer(key: string, buffer: Buffer): Promise<void> {
    const abs = this.resolveSafe(key);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, buffer);
  }

  async putFile(key: string, localFilePath: string): Promise<void> {
    const abs = this.resolveSafe(key);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.copyFileSync(localFilePath, abs);
  }

  async getBuffer(key: string): Promise<Buffer> {
    const abs = this.resolveSafe(key);
    if (!fs.existsSync(abs)) {
      throw new AppError(404, 'Stored document binary not found');
    }
    return fs.readFileSync(abs);
  }

  async streamToResponse(key: string, res: Response): Promise<boolean> {
    const abs = this.resolveSafe(key);
    if (!fs.existsSync(abs)) return false;
    await new Promise<void>((resolve, reject) => {
      const stream = fs.createReadStream(abs);
      stream.on('error', reject);
      stream.on('end', resolve);
      stream.pipe(res);
    });
    return true;
  }

  async moveObject(oldKey: string, newKey: string): Promise<void> {
    const oldAbs = this.resolveSafe(oldKey);
    const newAbs = this.resolveSafe(newKey);
    if (!fs.existsSync(oldAbs)) return;
    fs.mkdirSync(path.dirname(newAbs), { recursive: true });
    fs.renameSync(oldAbs, newAbs);
  }

  async copyObject(srcKey: string, destKey: string): Promise<void> {
    const srcAbs = this.resolveSafe(srcKey);
    const destAbs = this.resolveSafe(destKey);
    if (!fs.existsSync(srcAbs)) {
      throw new AppError(404, 'Source file unavailable for cloning');
    }
    fs.mkdirSync(path.dirname(destAbs), { recursive: true });
    fs.copyFileSync(srcAbs, destAbs);
  }

  async deleteObject(key: string): Promise<void> {
    const abs = this.resolveSafe(key);
    if (fs.existsSync(abs)) {
      fs.unlinkSync(abs);
    }
  }

  async exists(key: string): Promise<boolean> {
    return fs.existsSync(this.resolveSafe(key));
  }
}

export class S3StorageProvider implements StorageProvider {
  public readonly kind = 's3' as const;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(env: EnvConfig) {
    this.bucket = env.s3Bucket;
    this.client = new S3Client({
      region: env.s3Region || 'auto',
      endpoint: env.s3Endpoint || undefined,
      forcePathStyle: env.s3ForcePathStyle,
      credentials: {
        accessKeyId: env.s3AccessKeyId,
        secretAccessKey: env.s3SecretAccessKey,
      },
    });
  }

  async putBuffer(key: string, buffer: Buffer, contentType: string): Promise<void> {
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: normalizeKey(key),
        Body: buffer,
        ContentType: contentType,
      })
    );
  }

  async putFile(key: string, localFilePath: string, contentType: string): Promise<void> {
    const body = fs.readFileSync(localFilePath);
    await this.putBuffer(key, body, contentType);
  }

  async getBuffer(key: string): Promise<Buffer> {
    const out = await this.client.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: normalizeKey(key) })
    );
    const bytes = await out.Body?.transformToByteArray();
    if (!bytes) throw new AppError(404, 'Stored object empty or missing');
    return Buffer.from(bytes);
  }

  async streamToResponse(key: string, res: Response): Promise<boolean> {
    try {
      const out = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: normalizeKey(key) })
      );
      if (!out.Body) return false;
      const stream = out.Body as Readable;
      await new Promise<void>((resolve, reject) => {
        stream.on('error', reject);
        stream.on('end', resolve);
        stream.pipe(res);
      });
      return true;
    } catch {
      return false;
    }
  }

  async moveObject(oldKey: string, newKey: string, contentType: string): Promise<void> {
    await this.copyObject(oldKey, newKey, contentType);
    await this.deleteObject(oldKey);
  }

  async copyObject(srcKey: string, destKey: string, contentType: string): Promise<void> {
    const cleanSrc = normalizeKey(srcKey);
    const cleanDest = normalizeKey(destKey);
    await this.client.send(
      new CopyObjectCommand({
        Bucket: this.bucket,
        CopySource: `${this.bucket}/${encodeURIComponent(cleanSrc).replace(/%2F/g, '/')}`,
        Key: cleanDest,
        ContentType: contentType,
      })
    );
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(
      new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: normalizeKey(key),
      })
    );
  }

  async exists(key: string): Promise<boolean> {
    try {
      await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: normalizeKey(key) }));
      return true;
    } catch {
      return false;
    }
  }
}

export function createStorageProvider(env: EnvConfig): StorageProvider {
  if (env.s3Bucket && env.s3AccessKeyId && env.s3SecretAccessKey) {
    return new S3StorageProvider(env);
  }
  return new LocalStorageProvider(env.storageRoot);
}
