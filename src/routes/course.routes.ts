import { Router } from 'express';
import { courseController } from '../controllers/course.controller';
import { courseCommentController } from '../controllers/courseComment.controller';
import { documentController } from '../controllers/document.controller';
import { verifyAuth, optionalAuth, requireRole, requireApprovedTutor } from '../middlewares/auth.middleware';
import { optionalLessonMediaUpload } from '../middlewares/upload.middleware';

const courseRoutes = Router();

// Public routes
courseRoutes.get('/', courseController.list);

// Tutor specific course fetch (must be before /:id)
courseRoutes.get('/my-courses', verifyAuth, requireRole('tutor'), courseController.myCourses);

// Comment routes
courseRoutes.get('/:courseId/comments', courseCommentController.getByCourse);
courseRoutes.post('/:courseId/comments', verifyAuth, courseCommentController.create);
courseRoutes.delete('/comments/:commentId', verifyAuth, courseCommentController.delete);

// Document routes
courseRoutes.get('/:courseId/documents', optionalAuth, documentController.getByCourse);
courseRoutes.post('/:courseId/documents', verifyAuth, requireApprovedTutor, documentController.create);
courseRoutes.patch('/documents/:docId', verifyAuth, requireApprovedTutor, documentController.update);
courseRoutes.delete('/documents/:docId', verifyAuth, requireApprovedTutor, documentController.delete);

// Lesson routes (CourseLesson video lectures & AI summary)
courseRoutes.post(
  '/:id/lessons',
  verifyAuth,
  requireApprovedTutor,
  optionalLessonMediaUpload,
  courseController.addLesson
);
courseRoutes.patch(
  '/:id/lessons/:lessonId',
  verifyAuth,
  requireApprovedTutor,
  optionalLessonMediaUpload,
  courseController.updateLesson
);
courseRoutes.delete('/:id/lessons/:lessonId', verifyAuth, requireApprovedTutor, courseController.deleteLesson);
courseRoutes.get('/:id/lessons/:lessonId/summary', verifyAuth, courseController.getLessonSummary);
courseRoutes.post(
  '/:id/lessons/:lessonId/summarize',
  verifyAuth,
  requireApprovedTutor,
  optionalLessonMediaUpload,
  courseController.summarizeLesson
);
courseRoutes.patch(
  '/:id/lessons/:lessonId/summary',
  verifyAuth,
  requireApprovedTutor,
  courseController.updateLessonSummary
);
courseRoutes.get('/:id/progress', verifyAuth, courseController.getProgress);
courseRoutes.post(
  '/:id/lessons/:lessonId/watch-progress',
  verifyAuth,
  courseController.recordLessonWatchProgress
);
courseRoutes.get('/:id/my-attendance', verifyAuth, courseController.getMyAttendance);
courseRoutes.get('/:id/lesson-quizzes', verifyAuth, courseController.getLessonQuizzes);
courseRoutes.post(
  '/:id/lessons/:lessonId/progress',
  verifyAuth,
  courseController.updateLessonProgress
);

courseRoutes.get('/:id', optionalAuth, courseController.detail);

// Tutor protected routes
courseRoutes.post('/', verifyAuth, requireApprovedTutor, courseController.create);
courseRoutes.patch('/:id', verifyAuth, requireApprovedTutor, courseController.update);
courseRoutes.delete('/:id', verifyAuth, requireApprovedTutor, courseController.delete);

// Schedule routes
courseRoutes.post('/:id/schedules', verifyAuth, requireApprovedTutor, courseController.addSchedule);
courseRoutes.delete('/:id/schedules', verifyAuth, requireApprovedTutor, courseController.deleteSchedules);

export default courseRoutes;
