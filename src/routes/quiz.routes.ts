import { Router } from 'express';
import { quizController } from '../controllers/quiz.controller';
import { verifyAuth } from '../middlewares/auth.middleware';

const quizRoutes = Router();

quizRoutes.use(verifyAuth);

quizRoutes.get('/my-attempts', quizController.getMyAttempts);
quizRoutes.get('/attempts/:attemptId', quizController.getAttemptDetail);
quizRoutes.post('/simulate', quizController.simulateAttempt);
quizRoutes.post('/generate', quizController.generateQuiz);
quizRoutes.post('/generate-ai', quizController.generateQuiz);
quizRoutes.get('/by-lesson/:lessonId', quizController.getSharedLessonQuiz);
quizRoutes.post('/by-lesson/:lessonId/regenerate', quizController.regenerateSharedLessonQuiz);
quizRoutes.get('/:id', quizController.getQuizForTaking);
quizRoutes.post('/:id/submit', quizController.submitQuiz);

export default quizRoutes;
