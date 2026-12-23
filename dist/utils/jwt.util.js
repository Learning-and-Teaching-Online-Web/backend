"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.jwtUtil = void 0;
exports.assertJwtSecretsConfigured = assertJwtSecretsConfigured;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
require("../config/env");
// Khóa bí mật bắt buộc lấy từ biến môi trường; không có khóa mặc định trong code
// (khóa mặc định công khai cho phép bất kỳ ai giả mạo token, kể cả token admin).
function requireSecret(name) {
    const value = (process.env[name] || '').trim();
    if (!value) {
        // Chỉ khi chạy unit test (vitest) mới dùng khóa tạm, để test không phụ thuộc file .env.
        if (process.env.VITEST)
            return `vitest-only-${name}`;
        throw new Error(`Thiếu biến môi trường ${name}. Hãy đặt một chuỗi ngẫu nhiên dài trong file .env`);
    }
    return value;
}
exports.jwtUtil = {
    generateAccessToken(payload) {
        return jsonwebtoken_1.default.sign(payload, requireSecret('JWT_ACCESS_SECRET'), { expiresIn: '2h' });
    },
    generateRefreshToken(payload) {
        return jsonwebtoken_1.default.sign(payload, requireSecret('JWT_REFRESH_SECRET'), { expiresIn: '7d' });
    },
    verifyAccessToken(token) {
        return jsonwebtoken_1.default.verify(token, requireSecret('JWT_ACCESS_SECRET'));
    },
    verifyRefreshToken(token) {
        return jsonwebtoken_1.default.verify(token, requireSecret('JWT_REFRESH_SECRET'));
    },
    generateGoogleSignupToken(data) {
        const payload = { purpose: 'google_signup', ...data };
        return jsonwebtoken_1.default.sign(payload, requireSecret('JWT_ACCESS_SECRET'), { expiresIn: '15m' });
    },
    verifyGoogleSignupToken(token) {
        const decoded = jsonwebtoken_1.default.verify(token, requireSecret('JWT_ACCESS_SECRET'));
        if (decoded?.purpose !== 'google_signup' || !decoded.email) {
            throw new Error('invalid google signup token');
        }
        return decoded;
    }
};
/** Gọi khi khởi động server để dừng sớm nếu thiếu khóa JWT. */
function assertJwtSecretsConfigured() {
    requireSecret('JWT_ACCESS_SECRET');
    requireSecret('JWT_REFRESH_SECRET');
}
