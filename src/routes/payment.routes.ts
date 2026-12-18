import { Router } from 'express';
import { paymentController } from '../controllers/payment.controller';
import { verifyAuth } from '../middlewares/auth.middleware';

const paymentRoutes = Router();

// Public config endpoint (cho FE biết cổng nào đang bật & có cho phép Mock không)
paymentRoutes.get('/config', paymentController.getConfig);

// Public webhook endpoint (ZaloPay Server-to-Server Callback — xác thực bằng HMAC-SHA256 KEY2)
paymentRoutes.post('/zalopay/callback', paymentController.handleZaloPayCallback);

// Authenticated endpoints (Học viên & Gia sư)
paymentRoutes.post('/zalopay/create-order', verifyAuth, paymentController.createZaloPayOrder);
paymentRoutes.post('/zalopay/verify', verifyAuth, paymentController.verifyZaloPayOrder);

export default paymentRoutes;
