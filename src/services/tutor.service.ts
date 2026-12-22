import { tutorRepository } from '../repositories/tutor.repository';
import { markTutorDirty } from './advisorIndexer.service';
import {
  isValidVietnamesePhone,
  normalizeTrimmedString,
  requireNonEmptyText,
  validateFiniteNumber
} from '../utils/inputValidation.util';
import { bookingService } from './booking.service';

export const tutorService = {
  // Get dashboard statistics for the logged-in tutor
  async getStats(userId: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại hoặc tài khoản chưa đăng ký làm gia sư');
    }
    return await tutorRepository.getStats(tutor.tutor_id);
  },

  // Get student class bookings for this tutor
  async getBookings(userId: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }
    return await tutorRepository.getBookings(tutor.tutor_id);
  },

  // Approve or Reject booking request
  async updateBookingStatus(userId: string, bookingId: string, status: 'confirmed' | 'cancelled') {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }
    const updated = await tutorRepository.updateBookingStatus(bookingId, status);
    
    // Auto-generate class sessions if booking is approved
    if (status === 'confirmed') {
      try {
        await bookingService.generateClassSessionsForBooking(bookingId);
      } catch (e) {
        console.error("Failed to generate class sessions upon approval:", e);
      }
    }
    return updated;
  },

  // Get student reviews for this tutor
  async getReviews(userId: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }
    return await tutorRepository.getReviews(tutor.tutor_id);
  },

  // Get wallet details and history
  async getWallet(userId: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }
    return await tutorRepository.getWallet(userId, tutor.tutor_id);
  },

  // Request bank payout withdrawal
  async withdrawFunds(userId: string, amount: number, bankName: string, bankAccount: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }
    return await tutorRepository.withdrawFunds(userId, tutor.tutor_id, amount, bankName, bankAccount);
  },

  // Get tutor profile with certificates
  async getMyProfile(userId: string) {
    return await tutorRepository.getMyProfile(userId);
  },

  // Update tutor profile
  async updateMyProfile(userId: string, data: any) {
    if (data && typeof data === 'object') {
      if (data.full_name !== undefined) {
        data.full_name = requireNonEmptyText(data.full_name, 'Họ tên gia sư', { minLength: 2, maxLength: 100 });
      }
      if (data.phone !== undefined && data.phone !== null && normalizeTrimmedString(data.phone) !== '') {
        if (!isValidVietnamesePhone(data.phone)) {
          throw new Error('Số điện thoại không đúng định dạng Việt Nam');
        }
      }
      if (data.hourly_rate !== undefined && data.hourly_rate !== null && data.hourly_rate !== '') {
        data.hourly_rate = validateFiniteNumber(data.hourly_rate, 'Học phí mỗi giờ', { min: 0, max: 20_000_000 });
      }
      if (data.experience_years !== undefined && data.experience_years !== null && data.experience_years !== '') {
        data.experience_years = validateFiniteNumber(data.experience_years, 'Số năm kinh nghiệm', { min: 0, max: 60, integer: true });
      }
      if (data.graduation_year !== undefined && data.graduation_year !== null && data.graduation_year !== '') {
        const maxYear = new Date().getFullYear() + 10;
        data.graduation_year = validateFiniteNumber(data.graduation_year, 'Năm tốt nghiệp', { min: 1950, max: maxYear, integer: true });
      }
    }
    const updatedProfile = await tutorRepository.updateMyProfile(userId, data);
    const tutorIdForIndex = updatedProfile && typeof updatedProfile === 'object' && 'tutor_id' in updatedProfile ? String(updatedProfile.tutor_id) : null;
    markTutorDirty(tutorIdForIndex, { includeCourses: true });
    return updatedProfile;
  },

  // Add new certificate
  async addCertificate(userId: string, certData: any) {
    const tutor = await tutorRepository.getMyProfile(userId);
    return await tutorRepository.addCertificate(tutor.tutor_id, certData);
  },

  // Delete certificate
  async deleteCertificate(userId: string, certId: string) {
    const tutor = await tutorRepository.getMyProfile(userId);
    return await tutorRepository.deleteCertificate(tutor.tutor_id, certId);
  },

  // Get ClassSessions for the current tutor
  async getClassSessions(userId: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }
    return await tutorRepository.getClassSessions(tutor.tutor_id);
  }
};
