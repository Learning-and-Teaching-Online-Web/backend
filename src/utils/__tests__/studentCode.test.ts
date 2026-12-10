import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../config/prisma';
import { adminRepository } from '../../repositories/admin.repository';
import { bookingRepository } from '../../repositories/booking.repository';
import { favoriteRepository } from '../../repositories/favorite.repository';
import { quizRepository } from '../../repositories/quiz.repository';
import { userRepository } from '../../repositories/user.repository';
import {
  generateRandomStudentCode,
  generateUniqueStudentCode,
  isStudentCodeUniqueViolation,
  withUniqueStudentCodeRetry,
} from '../studentCode.util';

describe('studentCode.util — Sinh mã học viên HVxxxxxx chống trùng 2 lớp [BE-STU-01]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Test Case 1 (Format & Pre-check): luôn khớp /^HV\\d{6}$/ và thử lại khi findUnique báo trùng 2 lần đầu', async () => {
    for (let i = 0; i < 50; i++) {
      const code = generateRandomStudentCode();
      expect(code).toMatch(/^HV\d{6}$/);
      const numeric = Number(code.slice(2));
      expect(numeric).toBeGreaterThanOrEqual(100000);
      expect(numeric).toBeLessThanOrEqual(999999);
    }

    const findUniqueSpy = vi
      .spyOn(prisma.studentProfile, 'findUnique')
      .mockResolvedValueOnce({ student_id: 'stu-dup-1' } as never)
      .mockResolvedValueOnce({ student_id: 'stu-dup-2' } as never)
      .mockResolvedValueOnce(null);

    const uniqueCode = await generateUniqueStudentCode();

    expect(uniqueCode).toMatch(/^HV\d{6}$/);
    expect(findUniqueSpy).toHaveBeenCalledTimes(3);
  });

  it('Test Case 1b (Pre-check exhaust): ném lỗi rõ ràng khi vượt quá maxAttempts', async () => {
    const checkExists = vi.fn().mockResolvedValue(true);

    await expect(generateUniqueStudentCode(checkExists, 3)).rejects.toThrow(
      /Không thể sinh mã học viên duy nhất sau 3 lần thử/,
    );
    expect(checkExists).toHaveBeenCalledTimes(3);
  });

  it('Test Case 2 (Race condition P2002): tự sinh mã khác và retry thành công khi dính P2002 trên student_code', async () => {
    const checkExists = vi.fn().mockResolvedValue(false);
    const seenCodes: string[] = [];

    const operation = vi.fn(async (code: string) => {
      seenCodes.push(code);
      if (seenCodes.length === 1) {
        throw { code: 'P2002', meta: { target: ['student_code'] } };
      }
      return { student_id: 'stu-ok', student_code: code };
    });

    const result = await withUniqueStudentCodeRetry(operation, { checkExists });

    expect(operation).toHaveBeenCalledTimes(2);
    expect(result.student_id).toBe('stu-ok');
    expect(result.student_code).toMatch(/^HV\d{6}$/);
  });

  it('Test Case 2b (Vượt quá retry tối đa): ném lỗi rõ ràng khi P2002 lặp lại quá 5 lần', async () => {
    const checkExists = vi.fn().mockResolvedValue(false);
    const operation = vi.fn().mockRejectedValue({
      code: 'P2002',
      meta: { target: ['student_code'] },
    });

    await expect(withUniqueStudentCodeRetry(operation, { checkExists })).rejects.toThrow(
      /sau 5 lần thử/,
    );
    expect(operation).toHaveBeenCalledTimes(5);
  });

  it('Test Case 2c (Lỗi khác / P2002 trên user_id): không retry mà ném lại ngay', async () => {
    const checkExists = vi.fn().mockResolvedValue(false);

    expect(isStudentCodeUniqueViolation({ code: 'P2002', meta: { target: ['user_id'] } })).toBe(false);
    expect(isStudentCodeUniqueViolation({ code: 'P2002', meta: { target: ['student_code'] } })).toBe(true);

    const userIdDupOp = vi.fn().mockRejectedValue({
      code: 'P2002',
      meta: { target: ['user_id'] },
    });

    await expect(withUniqueStudentCodeRetry(userIdDupOp, { checkExists })).rejects.toEqual({
      code: 'P2002',
      meta: { target: ['user_id'] },
    });
    expect(userIdDupOp).toHaveBeenCalledTimes(1);
  });

  it('Gắn student_code + retry vào các repository tạo StudentProfile', async () => {
    vi.spyOn(prisma.studentProfile, 'findUnique').mockResolvedValue(null);

    const createSpy = vi
      .spyOn(prisma.studentProfile, 'create')
      .mockRejectedValueOnce({ code: 'P2002', meta: { target: ['student_code'] } })
      .mockImplementation((async (args: { data: { user_id: string; student_code?: string } }) => ({
        student_id: 'stu-created',
        user_id: args.data.user_id,
        student_code: args.data.student_code,
      })) as unknown as typeof prisma.studentProfile.create);

    const bookingStu = await bookingRepository.createStudentProfile('u-1');
    expect(bookingStu.student_code).toMatch(/^HV\d{6}$/);
    expect(createSpy).toHaveBeenCalledTimes(2); // 1 lần P2002 + 1 lần retry thành công

    const favStu = await favoriteRepository.createStudentProfile('u-2');
    expect(favStu.student_code).toMatch(/^HV\d{6}$/);

    const quizStu = await quizRepository.createStudentProfile('u-3');
    expect(quizStu.student_code).toMatch(/^HV\d{6}$/);

    const upsertSpy = vi.spyOn(prisma.studentProfile, 'upsert').mockResolvedValue({} as never);
    vi.spyOn(prisma.user, 'update').mockResolvedValue({ user_id: 'u-4', role: 'student' } as never);
    await adminRepository.updateUserRole('u-4', 'student');
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          user_id: 'u-4',
          student_code: expect.stringMatching(/^HV\d{6}$/),
        }),
        update: {},
      }),
    );

    vi.spyOn(prisma.user, 'create').mockResolvedValue({ user_id: 'u-5', role: 'student' } as never);
    vi.spyOn(userRepository, 'findById').mockResolvedValue({ user_id: 'u-5', role: 'student' } as never);
    await userRepository.createUser({
      email: 'hv@example.com',
      password: 'hash',
      full_name: 'Học viên A',
      role: 'student',
    });
    expect(upsertSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({
          user_id: 'u-5',
          student_code: expect.stringMatching(/^HV\d{6}$/),
        }),
      }),
    );
  });
});
