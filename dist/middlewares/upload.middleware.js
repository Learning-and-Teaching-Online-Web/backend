"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.optionalLessonMediaUpload = optionalLessonMediaUpload;
exports.cleanupUploadedTempFile = cleanupUploadedTempFile;
const promises_1 = __importDefault(require("node:fs/promises"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const multer_1 = __importDefault(require("multer"));
const lessonSummary_service_1 = require("../services/lessonSummary.service");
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
const storage = multer_1.default.diskStorage({
    destination: (_req, _file, cb) => {
        cb(null, node_os_1.default.tmpdir());
    },
    filename: (_req, file, cb) => {
        const ext = node_path_1.default.extname(file.originalname || '').toLowerCase() || '.mp4';
        cb(null, `lesson-upload-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`);
    }
});
function mediaFileFilter(_req, file, cb) {
    const mime = (file.mimetype || '').toLowerCase();
    const ext = node_path_1.default.extname(file.originalname || '').toLowerCase();
    if (mime.startsWith('video/') || mime.startsWith('audio/') || ALLOWED_MEDIA_EXTENSIONS.has(ext)) {
        cb(null, true);
        return;
    }
    cb(new Error('Định dạng tệp không hợp lệ. Chỉ hỗ trợ tệp video hoặc audio.'));
}
const uploadMiddleware = (0, multer_1.default)({
    storage,
    limits: {
        fileSize: lessonSummary_service_1.MAX_GEMINI_FILE_BYTES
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
function optionalLessonMediaUpload(req, res, next) {
    const contentType = req.headers['content-type'] || '';
    if (!contentType.toLowerCase().includes('multipart/form-data')) {
        next();
        return;
    }
    uploadMiddleware(req, res, (err) => {
        if (err) {
            const message = err instanceof Error ? err.message : 'Tải lên tệp video/audio thất bại.';
            res.status(400).json({ success: false, error: message });
            return;
        }
        const filesMap = req.files;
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
async function cleanupUploadedTempFile(filePath) {
    if (!filePath)
        return;
    try {
        await promises_1.default.unlink(filePath);
    }
    catch (err) {
        if (err.code !== 'ENOENT') {
            console.warn('[uploadMiddleware] Không thể xóa file tạm:', err);
        }
    }
}
