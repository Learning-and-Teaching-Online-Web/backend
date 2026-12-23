"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const classroom_controller_1 = require("../controllers/classroom.controller");
const auth_middleware_1 = require("../middlewares/auth.middleware");
const classroomRoutes = (0, express_1.Router)();
// GET /api/classroom/:scheduleId/access
classroomRoutes.get('/:scheduleId/access', auth_middleware_1.verifyAuth, classroom_controller_1.classroomController.checkAccess);
// PATCH /api/classroom/:scheduleId/status
classroomRoutes.patch('/:scheduleId/status', auth_middleware_1.verifyAuth, classroom_controller_1.classroomController.updateStatus);
// [BE-ATT-01] POST /api/classroom/:scheduleId/attendance/join | heartbeat | leave
classroomRoutes.post('/:scheduleId/attendance/join', auth_middleware_1.verifyAuth, classroom_controller_1.classroomController.joinAttendance);
classroomRoutes.post('/:scheduleId/attendance/heartbeat', auth_middleware_1.verifyAuth, classroom_controller_1.classroomController.heartbeatAttendance);
classroomRoutes.post('/:scheduleId/attendance/leave', auth_middleware_1.verifyAuth, classroom_controller_1.classroomController.leaveAttendance);
// [BE-ATT-02] GET & PATCH /api/classroom/:scheduleId/attendance
classroomRoutes.get('/:scheduleId/attendance', auth_middleware_1.verifyAuth, classroom_controller_1.classroomController.getAttendance);
classroomRoutes.post('/:scheduleId/attendance/roll-call', auth_middleware_1.verifyAuth, classroom_controller_1.classroomController.rollCallAttendance);
classroomRoutes.patch('/:scheduleId/attendance/:studentId', auth_middleware_1.verifyAuth, classroom_controller_1.classroomController.overrideAttendance);
exports.default = classroomRoutes;
