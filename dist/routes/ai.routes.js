"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const ai_controller_1 = require("../controllers/ai.controller");
const auth_middleware_1 = require("../middlewares/auth.middleware");
const rateLimit_middleware_1 = require("../middlewares/rateLimit.middleware");
const aiRoutes = (0, express_1.Router)();
// Khách vẫn chat được (optionalAuth); giới hạn theo người dùng, khách theo IP.
aiRoutes.post('/advisor/chat', auth_middleware_1.optionalAuth, rateLimit_middleware_1.advisorRateLimit, rateLimit_middleware_1.advisorDailyLimit, ai_controller_1.aiController.advisorChat);
aiRoutes.get('/advisor/history', auth_middleware_1.verifyAuth, ai_controller_1.aiController.advisorHistory);
exports.default = aiRoutes;
