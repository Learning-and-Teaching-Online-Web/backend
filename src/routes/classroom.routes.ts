import { Router } from 'express';
import { classroomController } from '../controllers/classroom.controller';
import { verifyAuth } from '../middlewares/auth.middleware';

const classroomRoutes = Router();

// GET /api/classroom/:scheduleId/access
classroomRoutes.get('/:scheduleId/access', verifyAuth, classroomController.checkAccess);

// PATCH /api/classroom/:scheduleId/status
classroomRoutes.patch('/:scheduleId/status', verifyAuth, classroomController.updateStatus);

// [BE-ATT-01] POST /api/classroom/:scheduleId/attendance/join | heartbeat | leave
classroomRoutes.post('/:scheduleId/attendance/join', verifyAuth, classroomController.joinAttendance);
classroomRoutes.post('/:scheduleId/attendance/heartbeat', verifyAuth, classroomController.heartbeatAttendance);
classroomRoutes.post('/:scheduleId/attendance/leave', verifyAuth, classroomController.leaveAttendance);

// [BE-ATT-02] GET & PATCH /api/classroom/:scheduleId/attendance
classroomRoutes.get('/:scheduleId/attendance', verifyAuth, classroomController.getAttendance);
classroomRoutes.post(
  '/:scheduleId/attendance/roll-call',
  verifyAuth,
  classroomController.rollCallAttendance
);
classroomRoutes.patch(
  '/:scheduleId/attendance/:studentId',
  verifyAuth,
  classroomController.overrideAttendance
);

export default classroomRoutes;

