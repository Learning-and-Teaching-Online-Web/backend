"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_P2002_MAX_RETRIES = exports.DEFAULT_PRECHECK_MAX_ATTEMPTS = exports.STUDENT_CODE_MAX_EXCLUSIVE = exports.STUDENT_CODE_MIN = exports.STUDENT_CODE_PREFIX = void 0;
exports.generateRandomStudentCode = generateRandomStudentCode;
exports.generateUniqueStudentCode = generateUniqueStudentCode;
exports.isStudentCodeUniqueViolation = isStudentCodeUniqueViolation;
exports.withUniqueStudentCodeRetry = withUniqueStudentCodeRetry;
const crypto_1 = __importDefault(require("crypto"));
const prisma_1 = require("../config/prisma");
exports.STUDENT_CODE_PREFIX = 'HV';
exports.STUDENT_CODE_MIN = 100000;
exports.STUDENT_CODE_MAX_EXCLUSIVE = 1000000;
exports.DEFAULT_PRECHECK_MAX_ATTEMPTS = 10;
exports.DEFAULT_P2002_MAX_RETRIES = 5;
/**
 * Sinh mã học viên ngẫu nhiên định dạng HV + 6 chữ số (HV100000–HV999999).
 */
function generateRandomStudentCode() {
    return `${exports.STUDENT_CODE_PREFIX}${crypto_1.default.randomInt(exports.STUDENT_CODE_MIN, exports.STUDENT_CODE_MAX_EXCLUSIVE)}`;
}
async function defaultCheckStudentCodeExists(code) {
    const existing = await prisma_1.prisma.studentProfile.findUnique({
        where: { student_code: code },
        select: { student_id: true },
    });
    return Boolean(existing);
}
/**
 * Lớp 1: Sinh mã học viên và kiểm tra trước trong DB để tránh trùng lặp.
 */
async function generateUniqueStudentCode(checkExists = defaultCheckStudentCodeExists, maxAttempts = exports.DEFAULT_PRECHECK_MAX_ATTEMPTS) {
    if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
        throw new Error('Số lần thử sinh mã học viên (maxAttempts) phải là số nguyên dương.');
    }
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        const candidate = generateRandomStudentCode();
        const exists = await checkExists(candidate);
        if (!exists) {
            return candidate;
        }
    }
    throw new Error(`Không thể sinh mã học viên duy nhất sau ${maxAttempts} lần thử.`);
}
function targetIncludesStudentCode(target) {
    if (typeof target === 'string') {
        return target.includes('student_code');
    }
    if (Array.isArray(target)) {
        return target.some((item) => typeof item === 'string' && item.includes('student_code'));
    }
    return false;
}
/**
 * Kiểm tra lỗi Prisma P2002 (Unique constraint) phát sinh trên cột student_code.
 */
function isStudentCodeUniqueViolation(error) {
    if (!error || typeof error !== 'object') {
        return false;
    }
    const errObj = error;
    if (errObj.code !== 'P2002') {
        return false;
    }
    if (targetIncludesStudentCode(errObj.meta?.target)) {
        return true;
    }
    const adapterFields = errObj.meta?.driverAdapterError?.cause?.constraint?.fields;
    if (targetIncludesStudentCode(adapterFields)) {
        return true;
    }
    if (typeof errObj.message === 'string' && errObj.message.includes('student_code')) {
        return true;
    }
    return false;
}
/**
 * Lớp 2: Bọc thao tác tạo StudentProfile. Nếu PostgreSQL ném Prisma P2002 trên student_code
 * (race condition khi đăng ký đồng thời), tự sinh mã mới và retry tối đa 5 lần.
 */
async function withUniqueStudentCodeRetry(operation, options = {}) {
    const checkExists = options.checkExists ?? defaultCheckStudentCodeExists;
    const maxPrecheckAttempts = options.maxPrecheckAttempts ?? exports.DEFAULT_PRECHECK_MAX_ATTEMPTS;
    const maxRetries = options.maxRetries ?? exports.DEFAULT_P2002_MAX_RETRIES;
    if (!Number.isInteger(maxRetries) || maxRetries < 1) {
        throw new Error('Số lần retry (maxRetries) phải là số nguyên dương.');
    }
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        const studentCode = await generateUniqueStudentCode(checkExists, maxPrecheckAttempts);
        try {
            return await operation(studentCode);
        }
        catch (error) {
            if (!isStudentCodeUniqueViolation(error)) {
                throw error;
            }
            if (attempt === maxRetries) {
                throw new Error(`Không thể tạo hồ sơ học viên do trùng mã học viên (P2002) sau ${maxRetries} lần thử.`);
            }
        }
    }
    throw new Error(`Không thể tạo hồ sơ học viên do trùng mã học viên (P2002) sau ${maxRetries} lần thử.`);
}
