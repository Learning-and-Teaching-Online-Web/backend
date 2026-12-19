import { Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { adminService, PolicyValidationError } from '../services/admin.service';
import { getAffectedBookings, refundBooking } from '../services/tutorRefund.service';

export const adminController = {
  // 1. Dashboard Statistics
  async getDashboardStats(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const rawYear = req.query.year;
      const rawMonth = req.query.month;

      const parsedYear =
        typeof rawYear === 'string' && rawYear.trim() !== '' ? Number(rawYear) : undefined;
      let parsedMonth: number | null | undefined = undefined;
      if (typeof rawMonth === 'string' && rawMonth.trim() !== '') {
        if (rawMonth.trim().toLowerCase() === 'all' || rawMonth.trim() === '0') {
          parsedMonth = null;
        } else {
          parsedMonth = Number(rawMonth);
        }
      }

      const stats = await adminService.getDashboardStats({
        year: parsedYear,
        month: parsedMonth,
      });
      res.status(200).json({ success: true, data: stats });
    } catch (error: unknown) {
      console.error('Error in getDashboardStats:', error);
      const message = error instanceof Error ? error.message : 'Internal server error';
      res.status(500).json({ success: false, error: message });
    }
  },

  // 2. User Management
  async getUsers(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const result = await adminService.getUsers(req.query);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      console.error('Error in getUsers:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  },

  async updateUserStatus(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.params.userId as string;
      const { status } = req.body;
      if (!status) {
        res.status(400).json({ success: false, error: 'Thiếu thông tin trạng thái' });
        return;
      }
      const user = await adminService.updateUserStatus(userId, status);
      res.status(200).json({ success: true, message: 'Cập nhật trạng thái người dùng thành công', data: user });
    } catch (error: any) {
      console.error('Error in updateUserStatus:', error);
      res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
    }
  },

  async updateUserRole(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.params.userId as string;
      const { role } = req.body;
      if (!role) {
        res.status(400).json({ success: false, error: 'Thiếu thông tin vai trò' });
        return;
      }
      const user = await adminService.updateUserRole(userId, role);
      res.status(200).json({ success: true, message: 'Cập nhật vai trò người dùng thành công', data: user });
    } catch (error: any) {
      console.error('Error in updateUserRole:', error);
      res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
    }
  },

  // 3. Tutor & Certificate Verification
  async getTutors(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const result = await adminService.getTutors(req.query);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      console.error('Error in getTutors:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  },

  async updateTutorVerification(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const tutorId = req.params.tutorId as string;
      const { status, adminNote } = req.body;
      if (!status) {
        res.status(400).json({ success: false, error: 'Thiếu trạng thái phê duyệt' });
        return;
      }
      const profile = await adminService.updateTutorVerification(tutorId, status, adminNote);
      res.status(200).json({ success: true, message: 'Cập nhật hồ sơ gia sư thành công', data: profile });
    } catch (error: any) {
      console.error('Error in updateTutorVerification:', error);
      res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
    }
  },

  async getTutorCertificates(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const tutorId = req.params.tutorId as string;
      const certificates = await adminService.getTutorCertificates(tutorId);
      res.status(200).json({ success: true, data: certificates });
    } catch (error: any) {
      console.error('Error in getTutorCertificates:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  },

  async updateCertificateStatus(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const certId = req.params.certId as string;
      const { status, adminNote } = req.body;
      const adminId = req.user?.id;

      if (!status) {
        res.status(400).json({ success: false, error: 'Thiếu trạng thái duyệt chứng chỉ' });
        return;
      }

      if (status === 'rejected' && !adminNote?.trim()) {
        res.status(400).json({ success: false, error: 'Vui lòng nhập lý do từ chối chứng chỉ.' });
        return;
      }

      const certificate = await adminService.updateCertificateStatus(certId, status, adminNote, adminId);
      res.status(200).json({ success: true, message: 'Duyệt chứng chỉ gia sư thành công', data: certificate });
    } catch (error: any) {
      console.error('Error in updateCertificateStatus:', error);
      res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
    }
  },

  // 4. Course Moderation
  async getCourses(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const result = await adminService.getCourses(req.query);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      console.error('Error in getCourses:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  },

  async updateCourseStatus(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const courseId = req.params.courseId as string;
      const { status } = req.body;
      if (!status) {
        res.status(400).json({ success: false, error: 'Thiếu trạng thái khóa học' });
        return;
      }
      const course = await adminService.updateCourseStatus(courseId, status);
      res.status(200).json({ success: true, message: 'Cập nhật trạng thái khóa học thành công', data: course });
    } catch (error: any) {
      console.error('Error in updateCourseStatus:', error);
      res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
    }
  },

  async getVideoLessons(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const result = await adminService.getVideoLessons(req.query);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      console.error('Error in getVideoLessons:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  },

  async reviewLesson(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const lessonId = req.params.lessonId as string;
      const { status, rejection_reason } = req.body || {};
      const adminId = req.user?.id;

      if (!status) {
        res.status(400).json({ success: false, error: 'Thiếu trạng thái kiểm duyệt bài giảng' });
        return;
      }

      const result = await adminService.reviewLesson(lessonId, status, rejection_reason, adminId);
      res.status(200).json({
        success: true,
        message:
          status === 'approved'
            ? 'Đã duyệt bài giảng video thành công!'
            : 'Đã từ chối bài giảng video và gửi lý do cho gia sư.',
        data: result.lesson,
        course_reverted_to_draft: result.course_reverted_to_draft
      });
    } catch (error: any) {
      console.error('Error in reviewLesson:', error);
      res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
    }
  },

  // 5. Payment history & Payouts management
  async getTransactions(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const result = await adminService.getTransactions(req.query);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      console.error('Error in getTransactions:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  },

  async getPayouts(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const result = await adminService.getPayouts(req.query);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      console.error('Error in getPayouts:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  },

  async getTutorAffectedBookings(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const data = await getAffectedBookings(req.params.tutorId as string);
      res.status(200).json({ success: true, data });
    } catch (error: unknown) {
      console.error('Error in getTutorAffectedBookings:', error);
      const message = error instanceof Error ? error.message : 'Yêu cầu không hợp lệ';
      res.status(400).json({ success: false, error: message });
    }
  },

  async refundBooking(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const { amount, clawbackFromTutor, note } = req.body ?? {};
      if (amount === undefined || amount === null || amount === '') {
        res.status(400).json({ success: false, error: 'Thiếu số tiền hoàn' });
        return;
      }
      const result = await refundBooking({
        bookingId: req.params.bookingId as string,
        amount: Number(amount),
        clawbackFromTutor: clawbackFromTutor !== false,
        note: typeof note === 'string' ? note : undefined,
        adminId: req.user?.id
      });
      res.status(200).json({ success: true, message: 'Hoàn tiền thành công', data: result });
    } catch (error: unknown) {
      console.error('Error in refundBooking:', error);
      const message = error instanceof Error ? error.message : 'Yêu cầu không hợp lệ';
      res.status(400).json({ success: false, error: message });
    }
  },

  async updatePayoutStatus(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const payoutId = req.params.payoutId as string;
      const { status, admin_note } = req.body;
      const adminId = req.user?.id;

      if (!status) {
        res.status(400).json({ success: false, error: 'Thiếu trạng thái rút tiền' });
        return;
      }

      const payout = await adminService.updatePayoutStatus(
        payoutId,
        status,
        adminId,
        typeof admin_note === 'string' ? admin_note : undefined
      );
      res.status(200).json({ success: true, message: 'Xử lý yêu cầu rút tiền thành công', data: payout });
    } catch (error: any) {
      console.error('Error in updatePayoutStatus:', error);
      res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
    }
  },

  async getCommissionLogs(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const result = await adminService.getCommissionLogs(req.query);
      res.status(200).json({ success: true, ...result });
    } catch (error: any) {
      console.error('Error in getCommissionLogs:', error);
      res.status(500).json({ success: false, error: error.message || 'Internal server error' });
    }
  },

  // 6. System Policy Configs management
  async getPolicies(_req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const data = await adminService.getPolicies();
      res.status(200).json({ success: true, data });
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Internal server error';
      console.error('Error in getPolicies:', error);
      res.status(500).json({ success: false, error: message });
    }
  },

  async updatePolicies(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const data = await adminService.updatePolicies(req.body);
      res.status(200).json({
        success: true,
        message: 'Cập nhật chính sách hệ thống thành công',
        data,
      });
    } catch (error: unknown) {
      if (error instanceof PolicyValidationError) {
        res.status(400).json({
          success: false,
          error: error.message,
          details: error.details,
        });
        return;
      }
      const message = error instanceof Error ? error.message : 'Không thể cập nhật chính sách hệ thống';
      console.error('Error in updatePolicies:', error);
      res.status(500).json({ success: false, error: message });
    }
  },
};
