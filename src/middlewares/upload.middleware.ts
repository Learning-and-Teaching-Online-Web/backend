import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer, { type FileFilterCallback } from 'multer';
import { MAX_GEMINI_FILE_BYTES } from '../services/lessonSummary.service';

const ALLOWED_MEDIA_EXTENSIONS = new Set([
  '.mp4',
  '.mov',
  '.avi',
  '.webm',
  '.mkv',
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.flac',
  '.aac'
]);

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    cb(null, os.tmpdir());
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase() || '.mp4';
    cb(null, `lesson-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
  }
});

function mediaFileFilter(
  _req: Request,
  file: Express.Multer.File,
  cb: FileFilterCallback
): void {
  const mime = (file.mimetype || '').toLowerCase();
  const ext = path.extname(file.originalname || '').toLowerCase();
  if (mime.startsWith('video/') || mime.startsWith('audio/') || ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
    cb(null, true);
    return;
  }
  cb(new Error('Định dạng tệp không hợp lệ. Chỉ hỗ trợ tệp video hoặc audio.'));
}

const uploadMiddleware = multer({
  storage,
  limits: {
    fileSize: MAX_GEMINI_FILE_BYTES
  },
  fileFilter: mediaFileFilter
}).fields([
  { name: 'file', maxCount: 1 },
  { name: 'media', maxCount: 1 }
]);

/**
 * Middleware xử lý optional multipart/form-data (file video/audio tạm vào os.tmpdir()).
 * Nếu request là application/json sẽ bỏ qua ngay để giữ nguyên luồng JSON.
 */
export function optionalLessonMediaUpload(
  req: Request,
  res: Response,
  next: NextFunction
): void {
  const contentType = req.headers['content-type'] || '';
  if (!contentType.toLowerCase().includes('multipart/form-data')) {
    next();
    return;
  }

  uploadMiddleware(req, res, (err: unknown) => {
    if (err) {
      const message = err instanceof Error ? err.message : 'Tải lên tệp video/audio thất bại.';
      res.status(400).json({ success: false, error: message });
      return;
    }

    const filesMap = req.files as Record<string, Express.Multer.File[]> | undefined;
    const pickedFile = filesMap?.file?.[0] || filesMap?.media?.[0];
    if (pickedFile && !req.file) {
      req.file = pickedFile;
    }

    next();
  });
}

/**
 * Xóa file tạm được multer tạo ra nếu controller lỗi trước khi đẩy job xử lý AI.
 */
export async function cleanupUploadedTempFile(filePath?: string): Promise<void> {
  if (!filePath) return;
  try {
    await fs.unlink(filePath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      console.warn('[uploadMiddleware] Không thể xóa file tạm:', err);
    }
  }
}
