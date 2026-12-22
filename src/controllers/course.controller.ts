import { Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { cleanupUploadedTempFile } from '../middlewares/upload.middleware';
import {
  CourseServiceError,
  courseService,
  type LessonMutationInput,
  type UploadedLessonMedia
} from '../services/course.service';
import type { UpdateLessonSummaryPayload } from '../types/lessonSummary.types';
import { AttendanceError, attendanceService } from '../services/attendance.service';
import { sharedLessonQuizService } from '../services/sharedLessonQuiz.service';

function resolveCourseErrorStatus(error: unknown, fallbackStatus = 400): { status: number; message: string } {
  if (error instanceof CourseServiceError || error instanceof AttendanceError) {
    return { status: error.statusCode, message: error.message };
  }
  const message = error instanceof Error ? error.message : String(error);
  return { status: fallbackStatus, message };
}

function extractUploadedMedia(req: AuthenticatedRequest): UploadedLessonMedia | undefined {
  if (!req.file?.path) return undefined;
  return {
    path: req.file.path,
    mimetype: req.file.mimetype,
    originalname: req.file.originalname
  };
}

export const courseController = {
  // Create a new course
  async create(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.createCourse(userId, req.body);
      res.status(201).json({ success: true, message: 'Tạo khóa học thành công', data: result });
    } catch (error: any) {
      console.error('Error in createCourse controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  // Update a course
  async update(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.updateCourse(userId, courseId, req.body);
      res.status(200).json({ success: true, message: 'Cập nhật khóa học thành công', data: result });
    } catch (error: any) {
      console.error('Error in updateCourse controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  // Delete/Archive a course
  async delete(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.deleteCourse(userId, courseId);
      res.status(200).json({ success: true, message: 'Xóa (Lưu trữ) khóa học thành công', data: result });
    } catch (error: any) {
      console.error('Error in deleteCourse controller:', error);
      res.status(400).json({ success: false, error: error.message || error });
    }
  },

  // Add teaching schedule slot to a course
  async addSchedule(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.addSchedule(userId, courseId, req.body);
      res.status(201).json({ success: true, message: 'Thêm lịch dạy thành công', data: result });
    } catch (error: any) {
      console.error('Error in addSchedule controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  // Delete all schedules of a course
  async deleteSchedules(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      await courseService.deleteCourseSchedules(userId, courseId);
      res.status(200).json({ success: true, message: 'Xóa lịch dạy thành công' });
    } catch (error: any) {
      console.error('Error in deleteSchedules controller:', error);
      res.status(400).json({ success: false, error: error.message || error });
    }
  },

  // Add lesson to a course
  async addLesson(req: AuthenticatedRequest, res: Response): Promise<void> {
    const uploadedFile = extractUploadedMedia(req);
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;

      if (!userId) {
        await cleanupUploadedTempFile(uploadedFile?.path);
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.addLesson(
        userId,
        courseId,
        (req.body || {}) as LessonMutationInput,
        uploadedFile
      );
      res.status(201).json({ success: true, message: 'Thêm bài giảng video thành công', data: result });
    } catch (error: unknown) {
      await cleanupUploadedTempFile(uploadedFile?.path);
      console.error('Error in addLesson controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  // Update a lesson in a course
  async updateLesson(req: AuthenticatedRequest, res: Response): Promise<void> {
    const uploadedFile = extractUploadedMedia(req);
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;
      const lessonId = req.params.lessonId as string;

      if (!userId) {
        await cleanupUploadedTempFile(uploadedFile?.path);
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.updateLesson(
        userId,
        courseId,
        lessonId,
        (req.body || {}) as LessonMutationInput,
        uploadedFile
      );
      res.status(200).json({ success: true, message: 'Cập nhật bài giảng video thành công', data: result });
    } catch (error: unknown) {
      await cleanupUploadedTempFile(uploadedFile?.path);
      console.error('Error in updateLesson controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  // Delete a lesson from a course
  async deleteLesson(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;
      const lessonId = req.params.lessonId as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.deleteLesson(userId, courseId, lessonId);
      res.status(200).json({ success: true, message: 'Xóa bài giảng video thành công', data: result });
    } catch (error: unknown) {
      console.error('Error in deleteLesson controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  /**
   * [BE-SUM-02] POST /api/courses/:id/lessons/:lessonId/summarize
   */
  async summarizeLesson(req: AuthenticatedRequest, res: Response): Promise<void> {
    const uploadedFile = extractUploadedMedia(req);
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;
      const lessonId = req.params.lessonId as string;

      if (!userId) {
        await cleanupUploadedTempFile(uploadedFile?.path);
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const body = (req.body || {}) as { video_url?: unknown; duration_seconds?: unknown };
      const result = await courseService.triggerLessonSummary(userId, courseId, lessonId, {
        videoUrl: typeof body.video_url === 'string' ? body.video_url : undefined,
        durationSeconds:
          body.duration_seconds !== undefined && Number.isFinite(Number(body.duration_seconds))
            ? Number(body.duration_seconds)
            : undefined,
        uploadedFile
      });

      res.status(202).json({
        success: true,
        message: 'Đã tiếp nhận yêu cầu tạo tóm tắt bài học bằng AI.',
        data: result
      });
    } catch (error: unknown) {
      await cleanupUploadedTempFile(uploadedFile?.path);
      console.error('Error in summarizeLesson controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  /**
   * [BE-SUM-02] PATCH /api/courses/:id/lessons/:lessonId/summary
   */
  async updateLessonSummary(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;
      const lessonId = req.params.lessonId as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.updateLessonSummary(
        userId,
        courseId,
        lessonId,
        (req.body || {}) as UpdateLessonSummaryPayload
      );

      res.status(200).json({
        success: true,
        message: 'Cập nhật nội dung tóm tắt bài học thành công.',
        data: result
      });
    } catch (error: unknown) {
      console.error('Error in updateLessonSummary controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  /**
   * [BE-SUM-02] GET /api/courses/:id/lessons/:lessonId/summary
   */
  async getLessonSummary(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
      const courseId = req.params.id as string;
      const lessonId = req.params.lessonId as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.getLessonSummary(userId, userRole, courseId, lessonId);
      res.status(200).json({ success: true, data: result });
    } catch (error: unknown) {
      console.error('Error in getLessonSummary controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  async getProgress(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const courseId = req.params.id as string;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.getCourseLessonProgress(userId, courseId);
      res.status(200).json({ success: true, data: result });
    } catch (error: unknown) {
      console.error('Error in getProgress controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  async getMyAttendance(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
      const courseId = req.params.id as string;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await attendanceService.getMyCourseAttendance(courseId, userId, userRole);
      res.status(200).json({ success: true, data: result });
    } catch (error: unknown) {
      console.error('Error in getMyAttendance controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  async getLessonQuizzes(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const courseId = req.params.id as string;
      const quizzesMap = await sharedLessonQuizService.getCourseLessonQuizzes(courseId);
      res.status(200).json({ success: true, data: quizzesMap });
    } catch (error: unknown) {
      console.error('Error in getLessonQuizzes controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  async recordLessonWatchProgress(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
      const courseId = req.params.id as string;
      const lessonId = req.params.lessonId as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const watchedSeconds = Number(req.body?.watched_seconds ?? 0);
      const durationSeconds = Number(req.body?.duration_seconds ?? 0);
      if (!Number.isFinite(watchedSeconds) || watchedSeconds < 0 || !Number.isFinite(durationSeconds) || durationSeconds < 0) {
        res.status(400).json({ success: false, error: 'Thông số thời lượng xem video không hợp lệ' });
        return;
      }

      const result = await courseService.recordLessonWatchProgress(
        userId,
        userRole,
        courseId,
        lessonId,
        { watchedSeconds, durationSeconds }
      );
      res.status(200).json({ success: true, data: result });
    } catch (error: unknown) {
      console.error('Error in recordLessonWatchProgress controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  async updateLessonProgress(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
      const courseId = req.params.id as string;
      const lessonId = req.params.lessonId as string;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const isCompleted =
        req.body && typeof req.body.is_completed === 'boolean' ? req.body.is_completed : true;
      const result = await courseService.updateLessonProgress(
        userId,
        userRole,
        courseId,
        lessonId,
        isCompleted
      );
      res.status(200).json({ success: true, data: result });
    } catch (error: unknown) {
      console.error('Error in updateLessonProgress controller:', error);
      const { status, message } = resolveCourseErrorStatus(error);
      res.status(status).json({ success: false, error: message });
    }
  },

  // Get list of courses with filtering (public view)
  async list(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const result = await courseService.listCourses(req.query);
      res.status(200).json({ success: true, data: result.data, total: result.total, page: result.page, limit: result.limit });
    } catch (error: any) {
      console.error('Error in listCourses controller:', error);
      res.status(500).json({ success: false, error: error.message || error });
    }
  },

  // Get list of courses for the current tutor
  async myCourses(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const result = await courseService.listMyCourses(userId, req.query);
      res.status(200).json({ success: true, data: result.data, total: result.total, page: result.page, limit: result.limit });
    } catch (error: any) {
      console.error('Error in myCourses controller:', error);
      res.status(500).json({ success: false, error: error.message || error });
    }
  },

  // Get course detailed info
  async detail(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const courseId = req.params.id as string;
      const result = await courseService.getCourseDetail(courseId, {
        userId: typeof req.user?.id === 'string' ? req.user.id : undefined,
        role: typeof req.user?.role === 'string' ? req.user.role : undefined
      });

      if (!result) {
        res.status(404).json({ success: false, error: 'Không tìm thấy khóa học này' });
        return;
      }

      res.status(200).json({ success: true, data: result });
    } catch (error: any) {
      console.error('Error in getCourseDetail controller:', error);
      res.status(500).json({ success: false, error: error.message || error });
    }
  }
};
