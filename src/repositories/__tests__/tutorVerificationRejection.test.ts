import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockTutorProfileUpdate,
  mockTutorProfileFindUnique,
  mockTutorCertificateUpdateMany,
} = vi.hoisted(() => ({
  mockTutorProfileUpdate: vi.fn(),
  mockTutorProfileFindUnique: vi.fn(),
  mockTutorCertificateUpdateMany: vi.fn(),
}));

vi.mock('../../config/prisma', () => ({
  prisma: {
    tutorProfile: {
      update: mockTutorProfileUpdate,
      findUnique: mockTutorProfileFindUnique,
    },
    tutorCertificate: {
      updateMany: mockTutorCertificateUpdateMany,
    },
  },
}));

vi.mock('../../config/supabase', () => ({
  supabaseAdmin: {
    storage: {
      createBucket: vi.fn(),
      from: vi.fn(),
    },
  },
}));

import { adminRepository } from '../admin.repository';
import { tutorRepository } from '../tutor.repository';

describe('Tutor profile verification rejection & resubmission', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('stores trimmed admin_note on tutor_profiles without rejecting pending certificates when admin rejects profile', async () => {
    mockTutorProfileUpdate.mockResolvedValue({
      tutor_id: 'tutor-1',
      verified_status: 'rejected',
      admin_note: 'Ảnh CCCD mặt trước bị mờ',
    });

    const result = await adminRepository.updateTutorVerificationStatus(
      'tutor-1',
      'rejected',
      '  Ảnh CCCD mặt trước bị mờ  ',
    );

    expect(mockTutorProfileUpdate).toHaveBeenCalledWith({
      where: { tutor_id: 'tutor-1' },
      data: {
        verified_status: 'rejected',
        admin_note: 'Ảnh CCCD mặt trước bị mờ',
      },
    });
    expect(mockTutorCertificateUpdateMany).not.toHaveBeenCalled();
    expect(result.admin_note).toBe('Ảnh CCCD mặt trước bị mờ');
  });

  it('clears admin_note and auto-approves pending certificates when admin approves profile', async () => {
    mockTutorProfileUpdate.mockResolvedValue({
      tutor_id: 'tutor-1',
      verified_status: 'approved',
      admin_note: null,
    });
    mockTutorCertificateUpdateMany.mockResolvedValue({ count: 2 });

    await adminRepository.updateTutorVerificationStatus('tutor-1', 'approved');

    expect(mockTutorProfileUpdate).toHaveBeenCalledWith({
      where: { tutor_id: 'tutor-1' },
      data: {
        verified_status: 'approved',
        admin_note: null,
      },
    });
    expect(mockTutorCertificateUpdateMany).toHaveBeenCalledWith({
      where: { tutor_id: 'tutor-1', status: 'pending' },
      data: { status: 'approved' },
    });
  });

  it('preserves rejected status and admin_note when tutor updates avatar with skipResubmit=true', async () => {
    mockTutorProfileFindUnique.mockResolvedValue({
      tutor_id: 'tutor-1',
      user_id: 'user-1',
      tutor_code: 'GS1234',
      full_name: 'Gia sư A',
      verified_status: 'rejected',
      admin_note: 'Thiếu ảnh CCCD',
      certificates: [],
      available_times: [],
      user: { email: 'tutor@example.com' },
    });
    mockTutorProfileUpdate.mockResolvedValue({
      tutor_id: 'tutor-1',
      user_id: 'user-1',
      tutor_code: 'GS1234',
      full_name: 'Gia sư A',
      avatar_url: 'data:image/png;base64,abc',
      verified_status: 'rejected',
      admin_note: 'Thiếu ảnh CCCD',
      certificates: [],
      available_times: [],
      user: { email: 'tutor@example.com' },
    });

    await tutorRepository.updateMyProfile('user-1', {
      avatarUrl: 'data:image/png;base64,abc',
      skipResubmit: true,
    });

    expect(mockTutorProfileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tutor_id: 'tutor-1' },
        data: {
          avatar_url: 'data:image/png;base64,abc',
        },
      }),
    );
  });

  it('resets verified_status to pending and clears admin_note when tutor saves full profile form', async () => {
    mockTutorProfileFindUnique.mockResolvedValue({
      tutor_id: 'tutor-1',
      user_id: 'user-1',
      tutor_code: 'GS1234',
      full_name: 'Gia sư A',
      verified_status: 'rejected',
      admin_note: 'Thiếu ảnh CCCD',
      certificates: [],
      available_times: [],
      user: { email: 'tutor@example.com' },
    });
    mockTutorProfileUpdate.mockResolvedValue({
      tutor_id: 'tutor-1',
      user_id: 'user-1',
      tutor_code: 'GS1234',
      full_name: 'Gia sư A',
      id_card_front_url: 'data:image/png;base64,cccd',
      verified_status: 'pending',
      admin_note: null,
      certificates: [],
      available_times: [],
      user: { email: 'tutor@example.com' },
    });

    await tutorRepository.updateMyProfile('user-1', {
      fullName: 'Gia sư A',
      id_card_front_url: 'data:image/png;base64,cccd',
    });

    expect(mockTutorProfileUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tutor_id: 'tutor-1' },
        data: expect.objectContaining({
          full_name: 'Gia sư A',
          id_card_front_url: 'data:image/png;base64,cccd',
          verified_status: 'pending',
          admin_note: null,
        }),
      }),
    );
  });
});
