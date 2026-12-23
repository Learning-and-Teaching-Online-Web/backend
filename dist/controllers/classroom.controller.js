"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.classroomController = void 0;
const classroom_service_1 = require("../services/classroom.service");
const attendance_service_1 = require("../services/attendance.service");
function sendAttendanceError(res, error, actionLabel) {
    if (error instanceof attendance_service_1.AttendanceError) {
        res.status(error.statusCode).json({
            success: false,
            error: error.message
        });
        return;
    }
    const errorMessage = error instanceof Error ? error.message : `Lỗi hệ thống khi ${actionLabel.toLowerCase()}`;
    console.error(`Error in ${actionLabel}:`, error);
    res.status(500).json({
        success: false,
        error: errorMessage
    });
}
async function handleStudentAttendanceAction(req, res, actionLabel, actionFn) {
    try {
        const userId = req.user?.id || req.user?.userId || req.user?.user_id;
        const userRole = req.user?.role || req.user?.user_metadata?.role;
        const scheduleId = Array.isArray(req.params.scheduleId)
            ? req.params.scheduleId[0]
            : req.params.scheduleId;
        if (!userId || !userRole) {
            res.status(401).json({
                success: false,
                error: 'Unauthorized: Bạn cần đăng nhập để thực hiện hành động này'
            });
            return;
        }
        if (userRole !== 'student') {
            res.status(403).json({
                success: false,
                error: 'Chỉ học viên mới thực hiện ghi nhận điểm danh vào/ra phòng học'
            });
            return;
        }
        const result = await actionFn(scheduleId, userId);
        res.status(200).json({
            success: true,
            message: `${actionLabel} thành công`,
            data: result
        });
    }
    catch (error) {
        sendAttendanceError(res, error, actionLabel);
    }
}
exports.classroomController = {
    /**
     * Endpoint GET /api/classroom/:scheduleId/access
     * Kiểm tra quyền truy cập vào phòng học trực tuyến
     */
    async checkAccess(req, res) {
        try {
            const userId = req.user?.id || req.user?.userId || req.user?.user_id;
            const userRole = req.user?.role || req.user?.user_metadata?.role;
            const scheduleId = Array.isArray(req.params.scheduleId)
                ? req.params.scheduleId[0]
                : req.params.scheduleId;
            if (!userId || !userRole) {
                res.status(401).json({
                    success: false,
                    error: 'Unauthorized: Bạn cần đăng nhập để thực hiện hành động này'
                });
                return;
            }
            const result = await classroom_service_1.classroomService.checkClassroomAccess(scheduleId, userId, userRole);
            res.status(200).json({
                success: true,
                message: 'Xác thực quyền vào phòng học thành công',
                data: result
            });
        }
        catch (error) {
            if (error instanceof classroom_service_1.ClassroomAccessError) {
                res.status(error.statusCode).json({
                    success: false,
                    error: error.message
                });
                return;
            }
            const errorMessage = error instanceof Error ? error.message : 'Lỗi hệ thống khi kiểm tra quyền vào lớp';
            console.error('Error in classroom checkAccess controller:', error);
            res.status(500).json({
                success: false,
                error: errorMessage
            });
        }
    },
    /**
     * Endpoint PATCH /api/classroom/:scheduleId/status
     * Cập nhật trạng thái buổi học (ongoing | completed)
     * Chỉ gia sư sở hữu khóa học mới có quyền thực hiện.
     */
    async updateStatus(req, res) {
        try {
            const userId = req.user?.id || req.user?.userId || req.user?.user_id;
            const userRole = req.user?.role || req.user?.user_metadata?.role;
            const scheduleId = Array.isArray(req.params.scheduleId)
                ? req.params.scheduleId[0]
                : req.params.scheduleId;
            const { status } = req.body || {};
            if (!userId || !userRole) {
                res.status(401).json({
                    success: false,
                    error: 'Unauthorized: Bạn cần đăng nhập để thực hiện hành động này'
                });
                return;
            }
            if (!status) {
                res.status(400).json({
                    success: false,
                    error: 'Trường status là bắt buộc (ongoing | completed)'
                });
                return;
            }
            const result = await classroom_service_1.classroomService.updateSessionStatus(scheduleId, status, userId, userRole);
            res.status(200).json({
                success: true,
                message: 'Cập nhật trạng thái buổi học thành công',
                data: result
            });
        }
        catch (error) {
            if (error instanceof classroom_service_1.ClassroomAccessError) {
                res.status(error.statusCode).json({
                    success: false,
                    error: error.message
                });
                return;
            }
            const errorMessage = error instanceof Error ? error.message : 'Lỗi hệ thống khi cập nhật trạng thái buổi học';
            console.error('Error in classroom updateStatus controller:', error);
            res.status(500).json({
                success: false,
                error: errorMessage
            });
        }
    },
    /**
     * [BE-ATT-01] POST /api/classroom/:scheduleId/attendance/join
     */
    async joinAttendance(req, res) {
        await handleStudentAttendanceAction(req, res, 'Ghi nhận giờ vào lớp', (scheduleId, userId) => attendance_service_1.attendanceService.recordJoin(scheduleId, userId));
    },
    /**
     * [BE-ATT-01] POST /api/classroom/:scheduleId/attendance/heartbeat
     */
    async heartbeatAttendance(req, res) {
        await handleStudentAttendanceAction(req, res, 'Cập nhật heartbeat học tập', (scheduleId, userId) => attendance_service_1.attendanceService.recordHeartbeat(scheduleId, userId));
    },
    /**
     * [BE-ATT-01] POST /api/classroom/:scheduleId/attendance/leave
     */
    async leaveAttendance(req, res) {
        await handleStudentAttendanceAction(req, res, 'Ghi nhận giờ rời lớp', (scheduleId, userId) => attendance_service_1.attendanceService.recordLeave(scheduleId, userId));
    },
    /**
     * [BE-ATT-02] GET /api/classroom/:scheduleId/attendance
     */
    async getAttendance(req, res) {
        try {
            const userId = req.user?.id || req.user?.userId || req.user?.user_id;
            const userRole = req.user?.role || req.user?.user_metadata?.role;
            const scheduleId = Array.isArray(req.params.scheduleId)
                ? req.params.scheduleId[0]
                : req.params.scheduleId;
            if (!userId || !userRole) {
                res.status(401).json({
                    success: false,
                    error: 'Unauthorized: Bạn cần đăng nhập để thực hiện hành động này'
                });
                return;
            }
            const data = await attendance_service_1.attendanceService.getSessionAttendance(scheduleId, userId, userRole);
            res.status(200).json({
                success: true,
                data
            });
        }
        catch (error) {
            sendAttendanceError(res, error, 'Lấy danh sách điểm danh');
        }
    },
    /**
     * [BE-ATT-02] PATCH /api/classroom/:scheduleId/attendance/:studentId
     */
    async overrideAttendance(req, res) {
        try {
            const userId = req.user?.id || req.user?.userId || req.user?.user_id;
            const userRole = req.user?.role || req.user?.user_metadata?.role;
            const scheduleId = Array.isArray(req.params.scheduleId)
                ? req.params.scheduleId[0]
                : req.params.scheduleId;
            const studentId = Array.isArray(req.params.studentId)
                ? req.params.studentId[0]
                : req.params.studentId;
            if (!userId || !userRole) {
                res.status(401).json({
                    success: false,
                    error: 'Unauthorized: Bạn cần đăng nhập để thực hiện hành động này'
                });
                return;
            }
            const body = (req.body || {});
            if (typeof body.status !== 'string' || !body.status.trim()) {
                res.status(400).json({
                    success: false,
                    error: 'Trường status là bắt buộc (present | late | absent | excused)'
                });
                return;
            }
            const data = await attendance_service_1.attendanceService.overrideAttendanceStatus({
                scheduleId,
                studentId,
                status: body.status.trim(),
                note: typeof body.note === 'string' ? body.note : null,
                tutorUserId: userId,
                tutorRole: userRole
            });
            res.status(200).json({
                success: true,
                message: 'Cập nhật trạng thái điểm danh thành công',
                data
            });
        }
        catch (error) {
            sendAttendanceError(res, error, 'Cập nhật trạng thái điểm danh');
        }
    },
    /**
     * [BE-ATT-03] POST /api/classroom/:scheduleId/attendance/roll-call
     * Gia sư bấm điểm danh trực tiếp trong phòng học cho các học viên đang có mặt tại thời điểm đó.
     */
    async rollCallAttendance(req, res) {
        try {
            const userId = req.user?.id || req.user?.userId || req.user?.user_id;
            const userRole = req.user?.role || req.user?.user_metadata?.role;
            const scheduleId = Array.isArray(req.params.scheduleId)
                ? req.params.scheduleId[0]
                : req.params.scheduleId;
            if (!userId || !userRole) {
                res.status(401).json({
                    success: false,
                    error: 'Unauthorized: Bạn cần đăng nhập để thực hiện hành động này'
                });
                return;
            }
            const data = await attendance_service_1.attendanceService.recordTutorRollCall(scheduleId, userId, userRole);
            res.status(200).json({
                success: true,
                message: 'Điểm danh trực tiếp thành công',
                data
            });
        }
        catch (error) {
            sendAttendanceError(res, error, 'Điểm danh trực tiếp');
        }
    }
};
