"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.courseCommentController = void 0;
const prisma_1 = require("../config/prisma");
const courseComment_repository_1 = require("../repositories/courseComment.repository");
exports.courseCommentController = {
    async getByCourse(req, res) {
        try {
            const courseId = req.params.courseId;
            if (!courseId) {
                res.status(400).json({ success: false, error: 'Thiếu ID khóa học' });
                return;
            }
            const comments = await courseComment_repository_1.courseCommentRepository.findByCourseId(courseId);
            res.status(200).json({ success: true, data: comments });
        }
        catch (error) {
            console.error('Error in getByCourse comments:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    async create(req, res) {
        try {
            const userId = req.user?.id || req.user?.user_id;
            const courseId = req.params.courseId;
            const { content, rating } = req.body || {};
            if (!userId) {
                res.status(401).json({ success: false, error: 'Bạn cần đăng nhập để gửi bình luận' });
                return;
            }
            if (!content || !String(content).trim()) {
                res.status(400).json({ success: false, error: 'Nội dung bình luận không được để trống' });
                return;
            }
            const userRole = req.user?.user_metadata?.role || req.user?.role;
            if (userRole && userRole !== 'student') {
                res.status(403).json({
                    success: false,
                    error: 'Chỉ tài khoản Học viên mới có quyền bình luận và đánh giá khóa học.'
                });
                return;
            }
            const course = await prisma_1.prisma.course.findUnique({
                where: { course_id: courseId }
            });
            if (!course) {
                res.status(404).json({ success: false, error: 'Không tìm thấy khóa học.' });
                return;
            }
            const studentProfile = await prisma_1.prisma.studentProfile.findUnique({
                where: { user_id: userId }
            });
            if (!studentProfile) {
                res.status(403).json({
                    success: false,
                    error: 'Chỉ tài khoản Học viên mới có quyền bình luận và đánh giá khóa học.'
                });
                return;
            }
            const hasRatingInput = rating !== undefined && rating !== null && String(rating).trim() !== '';
            let validRating;
            if (hasRatingInput) {
                const parsedRating = Number(rating);
                if (!Number.isInteger(parsedRating) || parsedRating < 1 || parsedRating > 5) {
                    res.status(400).json({
                        success: false,
                        error: 'Điểm đánh giá phải là số nguyên từ 1 đến 5 sao.'
                    });
                    return;
                }
                validRating = parsedRating;
                const booking = await prisma_1.prisma.booking.findFirst({
                    where: {
                        student_id: studentProfile.student_id,
                        course_id: courseId,
                        status: { not: 'cancelled' }
                    },
                    orderBy: { created_at: 'desc' }
                });
                if (!booking) {
                    res.status(403).json({
                        success: false,
                        error: 'Bạn chưa đăng ký mua khóa học này nên chưa thể gửi đánh giá.'
                    });
                    return;
                }
                const isPaid = booking.payment_status === 'paid' ||
                    booking.status === 'confirmed' ||
                    booking.status === 'completed';
                if (course.type === 'online') {
                    if (booking.status !== 'completed') {
                        res.status(403).json({
                            success: false,
                            error: 'Khóa học Online cần phải kết thúc toàn bộ khóa học (trạng thái Hoàn thành) mới có thể gửi đánh giá.'
                        });
                        return;
                    }
                }
                else if (!isPaid && Number(course.price) > 0) {
                    res.status(403).json({
                        success: false,
                        error: 'Bạn cần thanh toán khóa học thành công mới có thể gửi đánh giá.'
                    });
                    return;
                }
            }
            const newComment = await courseComment_repository_1.courseCommentRepository.create({
                course_id: courseId,
                user_id: userId,
                content: String(content).trim(),
                ...(validRating !== undefined ? { rating: validRating } : {})
            });
            res.status(201).json({
                success: true,
                message: validRating ? 'Đăng đánh giá thành công' : 'Đăng bình luận thành công',
                data: newComment
            });
        }
        catch (error) {
            console.error('Error in create course comment:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    async delete(req, res) {
        try {
            const userId = req.user?.id || req.user?.user_id;
            const commentId = req.params.commentId;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Bạn cần đăng nhập để thực hiện' });
                return;
            }
            const comment = await courseComment_repository_1.courseCommentRepository.findById(commentId);
            if (!comment) {
                res.status(404).json({ success: false, error: 'Không tìm thấy bình luận' });
                return;
            }
            const userRole = req.user?.user_metadata?.role || req.user?.role;
            if (comment.user_id !== userId && userRole !== 'admin') {
                res.status(403).json({ success: false, error: 'Bạn không có quyền xóa bình luận này' });
                return;
            }
            await courseComment_repository_1.courseCommentRepository.delete(commentId);
            res.status(200).json({ success: true, message: 'Xóa bình luận thành công' });
        }
        catch (error) {
            console.error('Error in delete course comment:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    }
};
