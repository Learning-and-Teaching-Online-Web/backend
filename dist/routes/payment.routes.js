"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const payment_controller_1 = require("../controllers/payment.controller");
const auth_middleware_1 = require("../middlewares/auth.middleware");
const paymentRoutes = (0, express_1.Router)();
// Public config endpoint (cho FE biết cổng nào đang bật & có cho phép Mock không)
paymentRoutes.get('/config', payment_controller_1.paymentController.getConfig);
// Public webhook endpoint (ZaloPay Server-to-Server Callback — xác thực bằng HMAC-SHA256 KEY2)
paymentRoutes.post('/zalopay/callback', payment_controller_1.paymentController.handleZaloPayCallback);
// Authenticated endpoints (Học viên & Gia sư)
paymentRoutes.post('/zalopay/create-order', auth_middleware_1.verifyAuth, payment_controller_1.paymentController.createZaloPayOrder);
paymentRoutes.post('/zalopay/verify', auth_middleware_1.verifyAuth, payment_controller_1.paymentController.verifyZaloPayOrder);
exports.default = paymentRoutes;
