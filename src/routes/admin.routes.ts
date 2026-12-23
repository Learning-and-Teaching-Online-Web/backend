import { Router } from 'express';
import { adminController } from '../controllers/admin.controller';
import { classRequestController } from '../controllers/classRequest.controller';
import { refundTicketController } from '../controllers/refundTicket.controller';
import { verifyAuth, requireRole } from '../middlewares/auth.middleware';


const adminRoutes = Router();

// Apply auth protection & role check for all admin routes
adminRoutes.use(verifyAuth);
adminRoutes.use(requireRole('admin'));

// 1. Dashboard statistics
adminRoutes.get('/stats', adminController.getDashboardStats);

// 2. User Management
adminRoutes.get('/users', adminController.getUsers);
adminRoutes.patch('/users/:userId/status', adminController.updateUserStatus);
adminRoutes.patch('/users/:userId/role', adminController.updateUserRole);

// 3. Tutor & Certificate Verification
adminRoutes.get('/tutors', adminController.getTutors);
adminRoutes.patch('/tutors/:tutorId/verify', adminController.updateTutorVerification);
adminRoutes.get('/tutors/:tutorId/certificates', adminController.getTutorCertificates);
adminRoutes.patch('/certificates/:certId/verify', adminController.updateCertificateStatus);

// 4. Course & Video Lesson Moderation
adminRoutes.get('/courses', adminController.getCourses);
adminRoutes.patch('/courses/:courseId/status', adminController.updateCourseStatus);
adminRoutes.get('/lessons', adminController.getVideoLessons);
adminRoutes.patch('/lessons/:lessonId/review', adminController.reviewLesson);

// 5. Payment & Payouts management
adminRoutes.get('/transactions', adminController.getTransactions);
adminRoutes.get('/commission-logs', adminController.getCommissionLogs);
adminRoutes.get('/payouts', adminController.getPayouts);
adminRoutes.patch('/payouts/:payoutId/status', adminController.updatePayoutStatus);

// 5b. Hoàn tiền thủ công khi gia sư bị khóa
adminRoutes.get('/tutors/:tutorId/affected-bookings', adminController.getTutorAffectedBookings);
adminRoutes.post('/bookings/:bookingId/refund', adminController.refundBooking);

// 6. Offline Class Requests management
adminRoutes.get('/class-requests', classRequestController.adminGetAll);
adminRoutes.patch('/class-requests/:id/approve-open', classRequestController.adminApproveOpen);
adminRoutes.patch('/class-requests/:id/reject', classRequestController.adminRejectClass);
adminRoutes.patch('/class-requests/:id/assign-tutor', classRequestController.adminAssignTutor);
adminRoutes.put('/class-requests/:id', classRequestController.adminUpdateClassRequest);

// 7. Refund Tickets management
adminRoutes.get('/refund-tickets', refundTicketController.getTickets);
adminRoutes.patch('/refund-tickets/:ticketId/process', refundTicketController.adminProcessTicket);

// 8. System Policies management
adminRoutes.get('/policies', adminController.getPolicies);
adminRoutes.put('/policies', adminController.updatePolicies);

export default adminRoutes;


