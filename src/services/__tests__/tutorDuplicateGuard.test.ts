import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockPrisma, mockStorage } = vi.hoisted(() => ({
  mockPrisma: {
    tutorProfile: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn().mockResolvedValue({ count: 0 }),
    },
    tutorCertificate: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
  } as any,
  mockStorage: {
    createBucket: vi.fn().mockResolvedValue({}),
    upload: vi.fn().mockResolvedValue({ error: null }),
    getPublicUrl: vi.fn((path: string) => ({
      data: { publicUrl: `https://storage.local/certificates/${path}` },
    })),
  },
}));

vi.mock('../../config/prisma', () => ({
  prisma: mockPrisma,
}));

vi.mock('../../config/supabase', () => ({
  supabaseAdmin: {
    storage: {
      createBucket: mockStorage.createBucket,
      from: () => ({
        upload: mockStorage.upload,
        getPublicUrl: mockStorage.getPublicUrl,
      }),
    },
  },
}));

import { tutorRepository, normalizeVietnamesePhone } from '../../repositories/tutor.repository';

describe('Chống gia sư tạo 2 tài khoản nộp hồ sơ/chứng chỉ trùng nhau', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('chuẩn hóa đúng các định dạng số điện thoại VN (+84 / 84 / khoảng trắng)', () => {
    expect(normalizeVietnamesePhone('+84 901-234-567')).toBe('0901234567');
    expect(normalizeVietnamesePhone('84901234567')).toBe('0901234567');
    expect(normalizeVietnamesePhone('0901 234 567')).toBe('0901234567');
  });

  it('chặn 409 khi tài khoản gia sư thứ 2 dùng trùng số điện thoại của gia sư khác', async () => {
    mockPrisma.tutorProfile.findUnique.mockResolvedValue({
      tutor_id: 'tutor-2',
      user_id: 'user-2',
      tutor_code: 'GS0002',
      certificates: [],
      available_times: [],
    });
    mockPrisma.tutorProfile.findMany.mockResolvedValue([
      { tutor_id: 'tutor-1', phone: '0901234567' },
    ]);

    await expect(
      tutorRepository.updateMyProfile('user-2', { phone: '+84 901 234 567' })
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(mockPrisma.tutorProfile.update).not.toHaveBeenCalled();
  });

  it('chặn 409 khi tài khoản gia sư thứ 2 tải lên cùng tệp ảnh chứng chỉ (trùng SHA-256)', async () => {
    const sampleBase64 = 'data:image/png;base64,' + Buffer.from('fake-degree-image-bytes').toString('base64');

    // Giả lập tài khoản gia sư khác đã nộp tệp ảnh có cùng SHA-256
    mockPrisma.tutorCertificate.findFirst.mockResolvedValueOnce({
      certificate_id: 'cert-existing-1',
    });

    await expect(
      tutorRepository.addCertificate('tutor-2', {
        title: 'Bằng cử nhân Sư phạm Toán',
        file_base64: sampleBase64,
        file_name: 'bang_cap.png',
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(mockStorage.upload).not.toHaveBeenCalled();
    expect(mockPrisma.tutorCertificate.create).not.toHaveBeenCalled();
  });

  it('chặn 409 khi tài khoản gia sư thứ 2 nộp trùng file_url chứng chỉ của gia sư khác', async () => {
    mockPrisma.tutorCertificate.findFirst.mockResolvedValueOnce({
      certificate_id: 'cert-existing-2',
    });

    await expect(
      tutorRepository.addCertificate('tutor-2', {
        title: 'Chứng chỉ IELTS 8.0',
        file_url: 'https://storage.local/certificates/tutor-1/ielts.pdf',
      })
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(mockPrisma.tutorCertificate.create).not.toHaveBeenCalled();
  });

  it('cho phép nộp chứng chỉ hợp lệ và gắn dấu vân tay sha256 vào tên file lưu trữ', async () => {
    const sampleBase64 = 'data:application/pdf;base64,' + Buffer.from('unique-pdf-content').toString('base64');
    mockPrisma.tutorCertificate.findFirst.mockResolvedValue(null);
    mockPrisma.tutorCertificate.create.mockImplementation(async ({ data }: any) => ({
      certificate_id: 'cert-new-1',
      ...data,
    }));

    const created = await tutorRepository.addCertificate('tutor-1', {
      title: 'Bằng tốt nghiệp Đại học',
      file_base64: sampleBase64,
      file_name: 'degree.pdf',
    });

    expect(mockStorage.upload).toHaveBeenCalledTimes(1);
    expect(created.file_url).toContain('sha256_');
  });
});
