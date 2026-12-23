"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.tutorRepository = void 0;
const prisma_1 = require("../config/prisma");
const supabase_1 = require("../config/supabase");
const client_1 = require("@prisma/client");
const transactionLabel_util_1 = require("../utils/transactionLabel.util");
function mapGradeIdsToEnums(ids) {
    if (!Array.isArray(ids))
        return [];
    return ids.map((id) => {
        const str = String(id).trim();
        if (Object.values(client_1.GradeLevel).includes(str))
            return str;
        const match = str.match(/(\d+)/);
        if (match) {
            const key = `grade_${match[1]}`;
            if (key in client_1.GradeLevel)
                return client_1.GradeLevel[key];
        }
        return null;
    }).filter(Boolean);
}
function formatTutorUser(tutor) {
    if (!tutor)
        return tutor;
    const rawName = tutor.full_name;
    const displayName = (rawName && rawName !== 'Người dùng') ? rawName : (tutor.user?.email ? tutor.user.email.split('@')[0] : 'Gia sư');
    tutor.full_name = displayName;
    if (tutor.user) {
        tutor.user.full_name = displayName;
        tutor.user.avatar_url = tutor.avatar_url || null;
        tutor.user.phone = tutor.phone || null;
    }
    return tutor;
}
/**
 * Dữ liệu gia sư trả về cho API công khai (không cần đăng nhập):
 * bỏ số điện thoại, ảnh CCCD, ghi chú nội bộ của Admin, email đăng nhập,
 * và thông tin liên hệ của học viên trong danh sách lớp offline.
 */
function toPublicTutor(tutor) {
    if (!tutor)
        return tutor;
    const { phone: _phone, id_card_front_url: _idCard, admin_note: _adminNote, ...rest } = tutor;
    if (rest.user) {
        const { email: _email, phone: _userPhone, ...publicUser } = rest.user;
        rest.user = publicUser;
    }
    if (Array.isArray(rest.offline_classes)) {
        rest.offline_classes = rest.offline_classes.map((cls) => {
            const { phone: _p, email: _e, student_id: _sid, ...publicCls } = cls || {};
            return publicCls;
        });
    }
    return rest;
}
exports.tutorRepository = {
    async findByUserId(userId) {
        const data = await prisma_1.prisma.tutorProfile.findUnique({
            where: { user_id: userId },
            include: {
                user: {
                    select: {
                        email: true
                    }
                }
            }
        });
        return formatTutorUser(data);
    },
    async findById(tutorId) {
        const data = await prisma_1.prisma.tutorProfile.findUnique({
            where: { tutor_id: tutorId },
            include: {
                certificates: {
                    orderBy: { created_at: 'desc' }
                },
                courses: {
                    where: { status: 'published' },
                    select: {
                        course_id: true,
                        title: true,
                        type: true,
                        price: true,
                        level: true,
                        total_sessions: true,
                        duration_minutes: true,
                        thumbnail_url: true,
                        created_at: true
                    }
                },
                user: {
                    select: {
                        email: true
                    }
                }
            }
        });
        if (!data)
            return null;
        const result = formatTutorUser(data);
        // Lấy danh sách các lớp offline (ClassRequest & OfflineClass) từ database
        try {
            const tutorCode = result.tutor_code;
            const [requests, activeOfflineClasses] = await Promise.all([
                prisma_1.prisma.classRequest.findMany({
                    where: {
                        OR: [
                            ...(tutorCode ? [{ selected_tutor_code: { equals: tutorCode, mode: 'insensitive' } }] : []),
                            { applications: { some: { tutor_id: tutorId } } }
                        ]
                    },
                    include: {
                        student: {
                            select: {
                                student_code: true,
                                full_name: true,
                                avatar_url: true
                            }
                        }
                    },
                    orderBy: { created_at: 'desc' }
                }),
                prisma_1.prisma.offlineClass.findMany({
                    where: { tutor_id: tutorId },
                    include: {
                        student: {
                            select: {
                                student_code: true,
                                full_name: true,
                                avatar_url: true
                            }
                        }
                    },
                    orderBy: { created_at: 'desc' }
                })
            ]);
            result.offline_classes = [...(activeOfflineClasses || []), ...(requests || [])];
        }
        catch (err) {
            console.error('Error fetching offline classes for tutor:', err);
            result.offline_classes = [];
        }
        return toPublicTutor(result);
    },
    async findAll() {
        const data = await prisma_1.prisma.tutorProfile.findMany({
            where: {
                verified_status: 'approved',
                user: {
                    status: 'active'
                }
            },
            orderBy: { rating: 'desc' },
            include: {
                user: {
                    select: {
                        email: true
                    }
                }
            }
        });
        return (data || []).map((t) => toPublicTutor(formatTutorUser(t)));
    },
    // Calculate statistics for the Tutor Dashboard
    async getStats(tutorId) {
        const coursesCount = await prisma_1.prisma.course.count({
            where: {
                tutor_id: tutorId,
                NOT: { status: 'archived' }
            }
        });
        const bookings = await prisma_1.prisma.booking.findMany({
            where: {
                course: { tutor_id: tutorId }
            }
        });
        // Count unique student profiles with successful/confirmed bookings
        const uniqueStudents = new Set(bookings
            .filter((b) => ['confirmed', 'completed'].includes(b.status))
            .map((b) => b.student_id));
        // Sum total earnings (total amount of confirmed/completed bookings)
        const totalEarnings = bookings
            .filter((b) => ['confirmed', 'completed'].includes(b.status))
            .reduce((sum, b) => sum + Number(b.total_amount) * 0.9, 0); // 10% platform fee deducted
        const tutor = await prisma_1.prisma.tutorProfile.findUnique({
            where: { tutor_id: tutorId },
            select: { rating: true }
        });
        const activeSchedulesCount = await prisma_1.prisma.courseSchedule.count({
            where: {
                course: { tutor_id: tutorId },
                booked_count: { gt: 0 }
            }
        });
        return {
            totalCourses: coursesCount,
            totalStudents: uniqueStudents.size,
            totalEarnings,
            averageRating: tutor?.rating ? Number(tutor.rating) : 0,
            activeSchedules: activeSchedulesCount
        };
    },
    // Fetch bookings for courses owned by this tutor
    async getBookings(tutorId) {
        const bookings = await prisma_1.prisma.booking.findMany({
            where: {
                course: { tutor_id: tutorId }
            },
            include: {
                student: {
                    include: {
                        user: {
                            select: {
                                email: true
                            }
                        }
                    }
                },
                course: {
                    select: {
                        title: true
                    }
                }
            },
            orderBy: {
                created_at: 'desc'
            }
        });
        return bookings.map((b) => {
            if (b.student?.user) {
                b.student.user.full_name = b.student.full_name || '';
                b.student.user.avatar_url = b.student.avatar_url || null;
                b.student.user.student_code = b.student.student_code || null;
            }
            return b;
        });
    },
    // Update a student booking status and optionally lock schedule
    async updateBookingStatus(bookingId, status, tutorId) {
        const booking = await prisma_1.prisma.booking.findUnique({
            where: { booking_id: bookingId },
            include: {
                course: { select: { tutor_id: true } }
            }
        });
        if (!booking)
            throw new Error('Không tìm thấy lượt đặt lớp này');
        // Chỉ gia sư sở hữu khóa học mới được duyệt/hủy lượt đặt lớp
        if (!tutorId || booking.course?.tutor_id !== tutorId) {
            throw new Error('Bạn không có quyền cập nhật lượt đặt lớp này');
        }
        // Trạng thái không đổi: không cập nhật lại để tránh cộng/trừ booked_count nhiều lần
        if (booking.status === status) {
            return booking;
        }
        // Update booking status
        const updatedBooking = await prisma_1.prisma.booking.update({
            where: { booking_id: bookingId },
            data: { status }
        });
        // Tiền học phí chỉ được cộng vào ví gia sư ở bước thanh toán (bookingService.payBooking / ZaloPay),
        // việc duyệt đơn không được cộng thêm tiền.
        if (status === 'confirmed') {
            if (booking.schedule_id) {
                await prisma_1.prisma.courseSchedule.update({
                    where: { schedule_id: booking.schedule_id },
                    data: { booked_count: { increment: 1 } }
                });
            }
        }
        else if (status === 'cancelled' && booking.status === 'confirmed') {
            if (booking.schedule_id) {
                await prisma_1.prisma.courseSchedule.update({
                    where: { schedule_id: booking.schedule_id },
                    data: { booked_count: { decrement: 1 } }
                });
            }
        }
        return updatedBooking;
    },
    // Fetch reviews left for this tutor
    async getReviews(tutorId) {
        const reviews = await prisma_1.prisma.review.findMany({
            where: { tutor_id: tutorId, is_visible: true },
            include: {
                student: {
                    include: {
                        user: {
                            select: {
                                email: true
                            }
                        }
                    }
                },
                booking: {
                    include: {
                        course: {
                            select: {
                                title: true
                            }
                        }
                    }
                }
            },
            orderBy: {
                created_at: 'desc'
            }
        });
        return reviews.map((r) => {
            if (r.student?.user) {
                r.student.user.full_name = r.student.full_name || '';
                r.student.user.avatar_url = r.student.avatar_url || null;
                r.student.user.student_code = r.student.student_code || null;
            }
            return r;
        });
    },
    // Fetch wallet balance and combined transaction log
    async getWallet(userId, tutorId) {
        const wallet = await prisma_1.prisma.wallet.findUnique({
            where: { user_id: userId }
        });
        // Get course enrollment transactions
        const walletTransactions = await prisma_1.prisma.transaction.findMany({
            where: { user_id: userId },
            include: {
                offline_class_payment: {
                    select: { type: true }
                }
            },
            orderBy: { created_at: 'desc' }
        });
        // Get payouts
        const payouts = await prisma_1.prisma.payout.findMany({
            where: { tutor_id: tutorId },
            orderBy: { created_at: 'desc' }
        });
        // Format transaction structure to align with UI expectations
        const formattedTransactions = [
            ...walletTransactions.map((tx) => {
                const label = (0, transactionLabel_util_1.resolveTransactionLabel)({
                    category: tx.category,
                    direction: tx.direction,
                    description: tx.description,
                    status: tx.status,
                    payment_method: tx.payment_method,
                    booking_id: tx.booking_id,
                    userRole: 'tutor',
                    offlinePaymentType: tx.offline_class_payment?.type,
                    zalopayCallbackData: tx.zalopay_callback_data
                });
                const isExpense = label.direction === 'debit';
                return {
                    transaction_id: tx.transaction_id,
                    type: (isExpense ? 'expense' : 'earning'),
                    category: label.category,
                    direction: label.direction,
                    amount: Number(tx.amount),
                    payment_method: tx.payment_method || 'wallet',
                    zalopay_order_id: tx.zalopay_order_id || null,
                    zalopay_trans_id: tx.zalopay_trans_id || null,
                    status: (tx.status === 'success' || tx.status === 'refunded') ? tx.status : tx.status === 'pending' ? 'pending' : 'failed',
                    description: tx.description || 'Học phí nhận từ học sinh',
                    paid_at: tx.paid_at || null,
                    created_at: tx.created_at
                };
            }),
            ...payouts.map((po) => ({
                transaction_id: po.payout_id,
                type: 'withdrawal',
                category: 'withdrawal',
                direction: 'debit',
                amount: Number(po.amount),
                payment_method: 'wallet',
                zalopay_order_id: null,
                zalopay_trans_id: null,
                status: po.status === 'completed' ? 'success' : po.status === 'pending' ? 'pending' : 'failed',
                description: `Rút tiền về ${po.bank_name || 'Ngân hàng'} (${po.bank_account || ''})`,
                paid_at: po.processed_at || null,
                created_at: po.created_at
            }))
        ].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        return {
            balance: wallet ? Number(wallet.balance) : 0,
            transactions: formattedTransactions
        };
    },
    // Create a withdrawal payout request
    async withdrawFunds(userId, tutorId, amount, bankName, bankAccount) {
        return await prisma_1.prisma.$transaction(async (tx) => {
            // Kiểm tra trạng thái tài khoản từ DB (JWT không biết tài khoản vừa bị khóa)
            const owner = await tx.user.findUnique({
                where: { user_id: userId },
                select: { status: true }
            });
            if (!owner || owner.status !== 'active') {
                throw new Error('Tài khoản đang bị khóa, tạm thời không thể rút tiền. Vui lòng liên hệ quản trị viên.');
            }
            // Trừ tiền có điều kiện (balance >= amount) trong 1 câu lệnh để tránh rút trùng/đua với thu hồi tiền
            const debited = await tx.wallet.updateMany({
                where: { user_id: userId, balance: { gte: amount } },
                data: {
                    balance: { decrement: amount },
                    frozen_balance: { increment: amount }
                }
            });
            if (debited.count !== 1) {
                throw new Error('Số dư ví không đủ để rút số tiền này.');
            }
            // Tạo lệnh rút tiền (Payout)
            const payout = await tx.payout.create({
                data: {
                    tutor_id: tutorId,
                    amount: amount,
                    bank_name: bankName,
                    bank_account: bankAccount,
                    status: 'pending'
                }
            });
            return payout;
        });
    },
    // Get tutor profile with certificates and grades
    async getMyProfile(userId) {
        const includeClause = {
            certificates: {
                orderBy: { created_at: 'desc' }
            },
            available_times: true,
            user: {
                select: {
                    email: true
                }
            }
        };
        let profile = await prisma_1.prisma.tutorProfile.findUnique({
            where: { user_id: userId },
            include: includeClause
        });
        if (!profile) {
            const generatedCode = `GS${Math.floor(1000 + Math.random() * 9000)}`;
            // Auto-create tutor profile if missing for tutor role
            profile = await prisma_1.prisma.tutorProfile.create({
                data: {
                    user_id: userId,
                    tutor_code: generatedCode,
                    verified_status: 'pending'
                },
                include: includeClause
            });
        }
        else if (!profile.tutor_code) {
            const generatedCode = `GS${Math.floor(1000 + Math.random() * 9000)}`;
            profile = await prisma_1.prisma.tutorProfile.update({
                where: { user_id: userId },
                data: { tutor_code: generatedCode },
                include: includeClause
            });
        }
        return formatTutorUser(profile);
    },
    // Update tutor profile fields
    async updateMyProfile(userId, data) {
        const tutor = await this.getMyProfile(userId);
        const updatePayload = {};
        if (data.fullName !== undefined || data.full_name !== undefined) {
            updatePayload.full_name = data.fullName || data.full_name;
        }
        if (data.phone !== undefined)
            updatePayload.phone = data.phone;
        if (data.avatarUrl !== undefined || data.avatar_url !== undefined) {
            updatePayload.avatar_url = data.avatarUrl || data.avatar_url;
        }
        if (data.dateOfBirth !== undefined || data.date_of_birth !== undefined) {
            const dob = data.dateOfBirth || data.date_of_birth;
            updatePayload.date_of_birth = dob ? new Date(dob) : null;
        }
        if (data.gender !== undefined)
            updatePayload.gender = data.gender;
        if (data.hometown !== undefined)
            updatePayload.hometown = data.hometown;
        if (data.current_address !== undefined || data.currentAddress !== undefined) {
            updatePayload.current_address = data.current_address || data.currentAddress;
        }
        if (data.id_card_front_url !== undefined)
            updatePayload.id_card_front_url = data.id_card_front_url;
        if (data.university !== undefined)
            updatePayload.university = data.university;
        if (data.major !== undefined)
            updatePayload.major = data.major;
        if (data.graduation_year !== undefined || data.graduationYear !== undefined) {
            updatePayload.graduation_year = Number(data.graduation_year || data.graduationYear);
        }
        if (data.current_role !== undefined || data.currentRole !== undefined) {
            updatePayload.current_role = data.current_role || data.currentRole;
        }
        if (data.min_salary_requirement !== undefined || data.minSalaryRequirement !== undefined) {
            updatePayload.min_salary_requirement = data.min_salary_requirement || data.minSalaryRequirement;
        }
        if (data.experience_years !== undefined || data.experienceYears !== undefined) {
            updatePayload.experience_years = Number(data.experience_years ?? data.experienceYears);
        }
        if (data.teaching_mode !== undefined || data.teachingMode !== undefined) {
            updatePayload.teaching_mode = data.teaching_mode || data.teachingMode;
        }
        if (tutor.verified_status === 'rejected') {
            updatePayload.verified_status = 'pending';
            updatePayload.admin_note = null;
        }
        // Xử lý lưu các khối lớp nhận dạy vào mảng grade_levels (GradeLevel[])
        const gradeIds = data.grade_ids || (Array.isArray(data.grades) ? data.grades : undefined);
        if (gradeIds !== undefined && Array.isArray(gradeIds)) {
            updatePayload.grade_levels = mapGradeIdsToEnums(gradeIds);
        }
        // Xử lý lưu các khung giờ rảnh dạy vào bảng tutor_available_times
        const availableTimes = data.available_times || data.availableTimes;
        if (availableTimes !== undefined && Array.isArray(availableTimes)) {
            await prisma_1.prisma.tutorAvailableTime.deleteMany({
                where: { tutor_id: tutor.tutor_id }
            });
            if (availableTimes.length > 0) {
                await prisma_1.prisma.tutorAvailableTime.createMany({
                    data: availableTimes.map((item) => ({
                        tutor_id: tutor.tutor_id,
                        day_of_week: item.day_of_week || item.dayOfWeek,
                        time_slot: item.time_slot || item.timeSlot
                    }))
                });
            }
        }
        const updatedProfile = await prisma_1.prisma.tutorProfile.update({
            where: { tutor_id: tutor.tutor_id },
            data: updatePayload,
            include: {
                certificates: {
                    orderBy: { created_at: 'desc' }
                },
                available_times: true,
                user: {
                    select: {
                        email: true
                    }
                }
            }
        });
        return formatTutorUser(updatedProfile);
    },
    // Add new certificate for tutor
    async addCertificate(tutorId, data) {
        let finalFileUrl = data.file_url || '';
        // Upload base64 file to Supabase Storage bucket 'certificates' if base64 provided
        if (data.file_base64) {
            try {
                // Ensure 'certificates' bucket exists
                try {
                    await supabase_1.supabaseAdmin.storage.createBucket('certificates', { public: true });
                }
                catch (_) {
                    // Ignore if bucket already exists
                }
                // Parse base64 string
                let base64Data = data.file_base64;
                let contentType = 'application/pdf';
                if (base64Data.includes(';base64,')) {
                    const parts = base64Data.split(';base64,');
                    contentType = parts[0].replace('data:', '') || 'application/pdf';
                    base64Data = parts[1];
                }
                const buffer = Buffer.from(base64Data, 'base64');
                const rawFileName = data.file_name || `cert_${Date.now()}.pdf`;
                const cleanFileName = rawFileName.replace(/[^a-zA-Z0-9._-]/g, '_');
                const storagePath = `${tutorId}/${Date.now()}_${cleanFileName}`;
                const { error: uploadError } = await supabase_1.supabaseAdmin.storage
                    .from('certificates')
                    .upload(storagePath, buffer, {
                    contentType,
                    upsert: true
                });
                if (uploadError) {
                    console.error('Error uploading certificate to Supabase Storage:', uploadError);
                    throw new Error(`Tải file lên Supabase Storage thất bại: ${uploadError.message}`);
                }
                const { data: urlData } = supabase_1.supabaseAdmin.storage
                    .from('certificates')
                    .getPublicUrl(storagePath);
                finalFileUrl = urlData.publicUrl;
            }
            catch (err) {
                console.error('Supabase storage process error:', err);
                throw new Error(err.message || 'Lỗi xử lý file chứng chỉ');
            }
        }
        if (!finalFileUrl) {
            throw new Error('Vui lòng chọn tệp chứng chỉ để tải lên.');
        }
        const cert = await prisma_1.prisma.tutorCertificate.create({
            data: {
                tutor_id: tutorId,
                title: data.title,
                file_url: finalFileUrl,
                file_type: data.file_type || 'PDF',
                issued_by: data.issued_by || null,
                issued_date: data.issued_date ? new Date(data.issued_date) : null,
                expiry_date: data.expiry_date ? new Date(data.expiry_date) : null,
                status: 'pending'
            }
        });
        // Reset profile status to pending if previously rejected when adding a new certificate
        await prisma_1.prisma.tutorProfile.updateMany({
            where: { tutor_id: tutorId, verified_status: 'rejected' },
            data: { verified_status: 'pending', admin_note: null }
        });
        return cert;
    },
    // Delete certificate
    async deleteCertificate(tutorId, certId) {
        const cert = await prisma_1.prisma.tutorCertificate.findFirst({
            where: { cert_id: certId, tutor_id: tutorId }
        });
        if (!cert)
            throw new Error('Không tìm thấy bằng cấp/chứng chỉ này');
        await prisma_1.prisma.tutorCertificate.delete({
            where: { cert_id: certId }
        });
        return true;
    },
    // Get ClassSessions from course_schedules for Tutor SchedulesTab
    async getClassSessions(tutorId) {
        const schedules = await prisma_1.prisma.courseSchedule.findMany({
            where: {
                course: {
                    tutor_id: tutorId,
                    type: 'online',
                    status: { not: 'archived' }
                }
            },
            include: {
                course: {
                    select: {
                        course_id: true,
                        title: true,
                        bookings: {
                            where: {
                                status: { in: ['confirmed', 'completed'] }
                            },
                            include: {
                                student: {
                                    select: {
                                        student_id: true,
                                        student_code: true,
                                        full_name: true,
                                        user: {
                                            select: { email: true }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            },
            orderBy: [
                { start_time: 'asc' },
                { session_number: 'asc' }
            ]
        });
        return schedules.map((s) => {
            const activeBookings = s.course?.bookings || [];
            const students = Array.from(new Set(activeBookings.map((b) => b.student?.full_name || b.student?.user?.email || 'Học viên')));
            const uniqueStudentDetails = new Map();
            for (const b of activeBookings) {
                const st = b.student;
                if (!st)
                    continue;
                const key = st.student_id || st.student_code || st.user?.email || st.full_name || 'student';
                if (!uniqueStudentDetails.has(key)) {
                    uniqueStudentDetails.set(key, {
                        student_code: st.student_code ?? null,
                        full_name: st.full_name || st.user?.email || 'Học viên'
                    });
                }
            }
            return {
                session_id: s.schedule_id,
                schedule_id: s.schedule_id,
                course_id: s.course_id,
                course_title: s.course?.title || 'Khóa học',
                session_number: s.session_number,
                title: s.title || `Buổi ${s.session_number || 1}`,
                scheduled_start: s.start_time,
                scheduled_end: s.end_time,
                room_id: s.room_id,
                status: s.status,
                booked_count: s.booked_count ?? activeBookings.length,
                max_slot: s.max_slot ?? 1,
                students,
                student_details: Array.from(uniqueStudentDetails.values()),
                student_name: students.length > 0 ? students.join(', ') : 'Chưa có học viên'
            };
        });
    }
};
