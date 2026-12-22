import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  isValidEmail,
  isValidVietnamesePhone,
  requireNonEmptyText,
  validateFiniteNumber,
  validateOptionalDateOfBirth
} from '../inputValidation.util';
import { authService } from '../../services/auth.service';
import { courseService } from '../../services/course.service';
import { tutorService } from '../../services/tutor.service';
import { tutorController } from '../../controllers/tutor.controller';
import { classRequestController } from '../../controllers/classRequest.controller';
import { tutorRepository } from '../../repositories/tutor.repository';

afterEach(() => {
  vi.restoreAllMocks();
});

function createMockRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    }
  };
  return res;
}

describe('Input validation utilities (BUG-012)', () => {
  it('kiểm tra định dạng email và số điện thoại Việt Nam', () => {
    expect(isValidEmail('student@novalearn.vn')).toBe(true);
    expect(isValidEmail('khong-phai-email')).toBe(false);
    expect(isValidEmail('   ')).toBe(false);

    expect(isValidVietnamesePhone('0912345678')).toBe(true);
    expect(isValidVietnamesePhone('+84 912-345-678')).toBe(true);
    expect(isValidVietnamesePhone('12345')).toBe(false);
    expect(isValidVietnamesePhone('abc0912345678')).toBe(false);
  });

  it('chặn chuỗi chỉ toàn khoảng trắng, số NaN/âm/vượt biên và ngày sinh tương lai', () => {
    expect(() => requireNonEmptyText('   ', 'Tiêu đề')).toThrow('không được để trống');
    expect(() => validateFiniteNumber('abc', 'Giá tiền', { min: 0 })).toThrow('số hợp lệ');
    expect(() => validateFiniteNumber(-100, 'Giá tiền', { min: 0 })).toThrow('không được nhỏ hơn');
    expect(() => validateFiniteNumber(1.5, 'Số buổi', { min: 1, integer: true })).toThrow('số nguyên');
    expect(() => validateOptionalDateOfBirth('2099-01-01')).toThrow('tương lai');
  });
});

describe('Endpoint input validation integration (mocked)', () => {
  it('authService.signUp chặn email sai định dạng, mật khẩu < 6 ký tự, SĐT sai và role lạ', async () => {
    await expect(
      authService.signUp({ email: 'bad-email', password: 'password123', fullName: 'Nguyễn Văn A' })
    ).rejects.toThrow('email');

    await expect(
      authService.signUp({ email: 'a@b.com', password: '123', fullName: 'Nguyễn Văn A' })
    ).rejects.toThrow('Mật khẩu');

    await expect(
      authService.signUp({ email: 'a@b.com', password: 'password123', fullName: 'Nguyễn Văn A', phone: '9999' })
    ).rejects.toThrow('Số điện thoại');

    await expect(
      authService.signUp({ email: 'a@b.com', password: 'password123', fullName: 'Nguyễn Văn A', role: 'superadmin' })
    ).rejects.toThrow('Vai trò');
  });

  it('courseService.createCourse chặn tiêu đề chỉ có khoảng trắng, giá NaN/âm và thời lượng sai biên', async () => {
    vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({ tutor_id: 'tutor-1' } as never);

    await expect(
      courseService.createCourse('u1', { title: '   ', subject: 'Toán', price: 100000 })
    ).rejects.toThrow('Tiêu đề khóa học');

    await expect(
      courseService.createCourse('u1', { title: 'Toán 10', subject: 'Toán', price: 'abc' })
    ).rejects.toThrow('Giá tiền');

    await expect(
      courseService.createCourse('u1', { title: 'Toán 10', subject: 'Toán', price: 200000, duration_minutes: 5 })
    ).rejects.toThrow('Thời lượng buổi học');
  });

  it('tutorService.updateMyProfile chặn SĐT sai, học phí âm và năm tốt nghiệp vô lý', async () => {
    await expect(
      tutorService.updateMyProfile('u1', { phone: '0000' })
    ).rejects.toThrow('Số điện thoại');

    await expect(
      tutorService.updateMyProfile('u1', { hourly_rate: -50000 })
    ).rejects.toThrow('Học phí mỗi giờ');

    await expect(
      tutorService.updateMyProfile('u1', { graduation_year: 1800 })
    ).rejects.toThrow('Năm tốt nghiệp');
  });

  it('tutorController.withdrawFunds chặn khi thiếu tên ngân hàng/số tài khoản hoặc số tiền NaN', async () => {
    const res1 = createMockRes();
    await tutorController.withdrawFunds(
      { user: { id: 'u1' }, body: { amount: 200000, bankName: '   ', bankAccount: '' } } as any,
      res1
    );
    expect(res1.statusCode).toBe(400);
    expect(res1.body.error).toContain('ngân hàng');

    const res2 = createMockRes();
    await tutorController.withdrawFunds(
      { user: { id: 'u1' }, body: { amount: 'abc', bankName: 'VCB', bankAccount: '123456' } } as any,
      res2
    );
    expect(res2.statusCode).toBe(400);
  });

  it('classRequestController.create chặn SĐT sai, học phí âm và số buổi/tuần vượt biên', async () => {
    const resPhone = createMockRes();
    await classRequestController.create(
      {
        user: { user_id: 'u1', role: 'student' },
        body: { student_name: 'Nguyễn Văn A', phone: '12345', address_detail: 'Hà Nội' }
      } as any,
      resPhone
    );
    expect(resPhone.statusCode).toBe(400);
    expect(resPhone.body.message).toContain('Số điện thoại');

    const resPrice = createMockRes();
    await classRequestController.create(
      {
        user: { user_id: 'u1', role: 'student' },
        body: {
          student_name: 'Nguyễn Văn A',
          phone: '0912345678',
          address_detail: 'Hà Nội',
          desired_price: -100000
        }
      } as any,
      resPrice
    );
    expect(resPrice.statusCode).toBe(400);
    expect(resPrice.body.message).toContain('Học phí đề xuất');

    const resSessions = createMockRes();
    await classRequestController.create(
      {
        user: { user_id: 'u1', role: 'student' },
        body: {
          student_name: 'Nguyễn Văn A',
          phone: '0912345678',
          address_detail: 'Hà Nội',
          sessions_per_week: 30
        }
      } as any,
      resSessions
    );
    expect(resSessions.statusCode).toBe(400);
    expect(resSessions.body.message).toContain('Số buổi học mỗi tuần');
  });
});
