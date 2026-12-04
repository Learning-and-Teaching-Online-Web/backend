import { Router } from 'express';
import { aiController } from '../controllers/ai.controller';
import { optionalAuth, verifyAuth } from '../middlewares/auth.middleware';
import { advisorDailyLimit, advisorRateLimit } from '../middlewares/rateLimit.middleware';

const aiRoutes = Router();

// Khách vẫn chat được (optionalAuth); giới hạn theo người dùng, khách theo IP.
aiRoutes.post('/advisor/chat', optionalAuth, advisorRateLimit, advisorDailyLimit, aiController.advisorChat);
aiRoutes.get('/advisor/history', verifyAuth, aiController.advisorHistory);

export default aiRoutes;
