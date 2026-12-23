"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminRepository = void 0;
const prisma_1 = require("../config/prisma");
const client_1 = require("@prisma/client");
const course_repository_1 = require("./course.repository");
const studentCode_util_1 = require("../utils/studentCode.util");
const transactionLabel_util_1 = require("../utils/transactionLabel.util");
const systemConfig_service_1 = require("../services/systemConfig.service");
const adminStats_util_1 = require("../utils/adminStats.util");
function formatUserWithProfile(user) {
    if (!user)
        return user;
    const profile = user.admin_profile || user.student_profile || user.tutor_profile;
    const rawName = profile?.full_name;
    const displayName = (rawName && rawName !== 'Người dùng') ? rawName : (user.email ? user.email.split('@')[0] : 'Người dùng');
    return {
        ...user,
        full_name: displayName,
        phone: profile?.phone || null,
        avatar_url: profile?.avatar_url || null,
        date_of_birth: profile?.date_of_birth || null,
        gender: profile?.gender || null,
        student_code: user.student_profile?.student_code || null,
        cccd: user.admin_profile?.cccd || null,
        position: user.admin_profile?.position || null
    };
}
exports.adminRepository = {
    // 1. Dashboard Stats (Full Financial Analytics + Period Filtering)
    async getDashboardStats(query = {}) {
        const nowVn = (0, adminStats_util_1.getVietnamYearMonth)(new Date());
        const selectedYear = typeof query.year === 'number' && Number.isInteger(query.year) && query.year >= 2020 && query.year <= 2100
            ? query.year
            : nowVn.year;
        const selectedMonth = query.month === null
            ? null
            : typeof query.month === 'number' && Number.isInteger(query.month) && query.month >= 1 && query.month <= 12
                ? query.month
                : nowVn.month;
        const [totalStudents, totalTutors, totalCourses, rawBookings, rawOfflinePayments, activeOfflineClasses, rawTransactions, rawTutors, rawWallets, completedPayoutAgg, pendingTutors, pendingPayoutAgg, pendingVideoLessons, pendingClassRequests, pendingRefundTickets, policySettings,] = await Promise.all([
            prisma_1.prisma.studentProfile.count(),
            prisma_1.prisma.tutorProfile.count(),
            prisma_1.prisma.course.count({
                where: { NOT: { status: 'archived' } },
            }),
            prisma_1.prisma.booking.findMany({
                select: {
                    booking_id: true,
                    status: true,
                    payment_status: true,
                    total_amount: true,
                    platform_fee: true,
                    created_at: true,
                    course: {
                        select: {
                            type: true,
                            tutor_id: true,
                        },
                    },
                },
            }),
            prisma_1.prisma.offlineClassPayment.findMany({
                select: {
                    type: true,
                    status: true,
                    required_amount: true,
                    paid_amount: true,
                    penalty_amount: true,
                    refunded_amount: true,
                    paid_at: true,
                    created_at: true,
                    offline_class: { select: { status: true } },
                },
            }),
            prisma_1.prisma.offlineClass.count({
                where: { status: 'ACTIVE' },
            }),
            prisma_1.prisma.transaction.findMany({
                select: {
                    amount: true,
                    payment_method: true,
                    status: true,
                    created_at: true,
                },
            }),
            prisma_1.prisma.tutorProfile.findMany({
                include: {
                    user: {
                        select: {
                            email: true,
                            wallets: {
                                select: {
                                    balance: true,
                                    frozen_balance: true,
                                },
                            },
                        },
                    },
                    payouts: {
                        where: { status: 'completed' },
                        select: { amount: true },
                    },
                    offline_classes: {
                        where: { status: 'ACTIVE' },
                        select: { class_id: true },
                    },
                },
            }),
            prisma_1.prisma.wallet.findMany({
                select: {
                    balance: true,
                    frozen_balance: true,
                    user: {
                        select: { role: true },
                    },
                },
            }),
            prisma_1.prisma.payout.aggregate({
                where: { status: 'completed' },
                _sum: { amount: true },
            }),
            prisma_1.prisma.tutorProfile.count({
                where: { verified_status: 'pending' },
            }),
            prisma_1.prisma.payout.aggregate({
                where: { status: 'pending' },
                _count: { payout_id: true },
                _sum: { amount: true },
            }),
            prisma_1.prisma.courseLesson.count({
                where: { approval_status: 'pending' },
            }),
            prisma_1.prisma.classRequest.count({
                where: { status: 'PENDING_ADMIN' },
            }),
            prisma_1.prisma.refundTicket.count({
                where: { status: 'PENDING' },
            }),
            (0, systemConfig_service_1.getPolicySettings)(),
        ]);
        const bookingRecords = rawBookings.map((b) => ({
            booking_id: b.booking_id,
            status: b.status,
            payment_status: b.payment_status,
            total_amount: Number(b.total_amount),
            platform_fee: Number(b.platform_fee),
            created_at: b.created_at,
            course_type: b.course.type,
            tutor_id: b.course.tutor_id,
        }));
        const offlinePaymentRecords = rawOfflinePayments.map((p) => ({
            type: p.type,
            status: p.status,
            required_amount: Number(p.required_amount),
            paid_amount: p.paid_amount !== null ? Number(p.paid_amount) : null,
            penalty_amount: p.penalty_amount !== null ? Number(p.penalty_amount) : null,
            refunded_amount: p.refunded_amount !== null ? Number(p.refunded_amount) : null,
            paid_at: p.paid_at,
            created_at: p.created_at,
            class_status: p.offline_class?.status ?? null,
        }));
        const txRecords = rawTransactions.map((t) => ({
            amount: Number(t.amount),
            payment_method: t.payment_method,
            status: t.status,
            created_at: t.created_at,
        }));
        const tutorInputs = rawTutors.map((t) => ({
            tutor_id: t.tutor_id,
            tutor_code: t.tutor_code || null,
            name: t.full_name || t.user?.email || 'N/A',
            email: t.user?.email || 'N/A',
            avatar_url: t.avatar_url || null,
            rating: t.rating ? Number(t.rating) : 0,
            experience_years: t.experience_years || 0,
            walletBalance: t.user?.wallets ? Number(t.user.wallets.balance) : 0,
            frozenBalance: t.user?.wallets ? Number(t.user.wallets.frozen_balance) : 0,
            totalWithdrawn: t.payouts.reduce((sum, po) => sum + Number(po.amount), 0),
            offlineClassesCount: t.offline_classes.length,
        }));
        let totalAvailableBalance = 0;
        let totalTutorBalance = 0;
        let totalStudentBalance = 0;
        let totalFrozenBalance = 0;
        for (const w of rawWallets) {
            if (w.user.role !== 'tutor' && w.user.role !== 'student') {
                continue;
            }
            const bal = Number(w.balance);
            const frozen = Number(w.frozen_balance);
            totalAvailableBalance += bal;
            totalFrozenBalance += frozen;
            if (w.user.role === 'tutor') {
                totalTutorBalance += bal;
            }
            else if (w.user.role === 'student') {
                totalStudentBalance += bal;
            }
        }
        const walletLiability = {
            totalAvailableBalance,
            totalTutorBalance,
            totalStudentBalance,
            totalFrozenBalance,
            totalPaidOut: completedPayoutAgg._sum.amount ? Number(completedPayoutAgg._sum.amount) : 0,
        };
        const analytics = (0, adminStats_util_1.aggregateFinancialAnalytics)({
            bookings: bookingRecords,
            offlinePayments: offlinePaymentRecords,
            transactions: txRecords,
            tutors: tutorInputs,
            walletLiability,
            selectedYear,
            selectedMonth,
            fallbackPlatformFeePercent: policySettings.platformFeePercent,
        });
        const totalBookings = bookingRecords.length;
        const paidBookings = bookingRecords.filter((b) => (0, adminStats_util_1.isPaidBooking)(b)).length;
        const confirmedBookings = bookingRecords.filter((b) => b.status === 'confirmed').length;
        const completedBookings = bookingRecords.filter((b) => b.status === 'completed').length;
        const cancelledBookings = bookingRecords.filter((b) => b.status === 'cancelled').length;
        const completionRate = paidBookings > 0 ? Math.round((completedBookings / paidBookings) * 100) : 0;
        const paidConversionRate = totalBookings > 0 ? Math.round((paidBookings / totalBookings) * 100) : 0;
        const pendingActions = {
            pendingTutors,
            pendingPayoutsCount: pendingPayoutAgg._count.payout_id,
            pendingPayoutsAmount: pendingPayoutAgg._sum.amount ? Number(pendingPayoutAgg._sum.amount) : 0,
            pendingVideoLessons,
            pendingClassRequests,
            pendingRefundTickets,
        };
        return {
            totalStudents,
            totalTutors,
            totalCourses,
            totalRevenue: analytics.allTimeRevenue.netRevenue,
            completionRate,
            bookingStats: {
                total: totalBookings,
                paid: paidBookings,
                confirmed: confirmedBookings,
                completed: completedBookings,
                cancelled: cancelledBookings,
                activeOfflineClasses,
                paidConversionRate,
            },
            topTutors: analytics.tutorEarnings.slice(0, 5).map((t) => ({
                tutor_id: t.tutor_id,
                name: t.name,
                email: t.email,
                avatar_url: t.avatar_url,
                rating: t.rating,
                experience_years: t.experience_years,
            })),
            period: {
                year: selectedYear,
                month: selectedMonth,
                availableYears: analytics.availableYears,
            },
            allTimeRevenue: analytics.allTimeRevenue,
            selectedPeriodRevenue: analytics.selectedPeriodRevenue,
            previousPeriodRevenue: analytics.previousPeriodRevenue,
            netRevenueGrowthPercent: analytics.netRevenueGrowthPercent,
            gmvGrowthPercent: analytics.gmvGrowthPercent,
            monthlySeries: analytics.monthlySeries,
            revenueByChannel: analytics.revenueByChannel,
            paymentGateways: analytics.paymentGateways,
            tutorEarnings: analytics.tutorEarnings,
            walletLiability,
            pendingActions,
        };
    },
    // 2. User Management
    async getUsers(filters) {
        const page = filters.page || 1;
        const limit = filters.limit || 10;
        const skip = (page - 1) * limit;
        const whereClause = {};
        if (filters.role) {
            whereClause.role = filters.role;
        }
        if (filters.status) {
            whereClause.status = filters.status;
        }
        if (filters.search) {
            whereClause.OR = [
                { student_profile: { full_name: { contains: filters.search, mode: 'insensitive' } } },
                { student_profile: { student_code: { contains: filters.search, mode: 'insensitive' } } },
                { tutor_profile: { full_name: { contains: filters.search, mode: 'insensitive' } } },
                { admin_profile: { full_name: { contains: filters.search, mode: 'insensitive' } } },
                { email: { contains: filters.search, mode: 'insensitive' } }
            ];
        }
        const [users, total] = await Promise.all([
            prisma_1.prisma.user.findMany({
                where: whereClause,
                include: {
                    admin_profile: true,
                    student_profile: true,
                    tutor_profile: {
                        include: {
                            certificates: true
                        }
                    }
                },
                orderBy: { created_at: 'desc' },
                skip,
                take: limit
            }),
            prisma_1.prisma.user.count({ where: whereClause })
        ]);
        return { users: users.map(formatUserWithProfile), total };
    },
    async updateUserStatus(userId, status) {
        return await prisma_1.prisma.user.update({
            where: { user_id: userId },
            data: { status }
        });
    },
    async updateUserRole(userId, role) {
        const updatedUser = await prisma_1.prisma.user.update({
            where: { user_id: userId },
            data: { role }
        });
        // Ensure profiles are created when role changes
        if (role === 'tutor') {
            await prisma_1.prisma.tutorProfile.upsert({
                where: { user_id: userId },
                create: { user_id: userId },
                update: {}
            });
        }
        else if (role === 'student') {
            await (0, studentCode_util_1.withUniqueStudentCodeRetry)((studentCode) => prisma_1.prisma.studentProfile.upsert({
                where: { user_id: userId },
                create: { user_id: userId, student_code: studentCode },
                update: {}
            }));
        }
        else if (role === 'admin') {
            await prisma_1.prisma.adminProfile.upsert({
                where: { user_id: userId },
                create: { user_id: userId, full_name: 'Admin' },
                update: {}
            });
        }
        return updatedUser;
    },
    // 3. Tutor Profile & Certificate Verification
    async getTutors(filters) {
        const page = filters.page || 1;
        const limit = filters.limit || 10;
        const skip = (page - 1) * limit;
        const whereClause = {};
        if (filters.verifiedStatus) {
            whereClause.verified_status = filters.verifiedStatus;
        }
        const [tutors, total] = await Promise.all([
            prisma_1.prisma.tutorProfile.findMany({
                where: whereClause,
                include: {
                    user: {
                        select: {
                            email: true
                        }
                    },
                    certificates: true
                },
                orderBy: { created_at: 'desc' },
                skip,
                take: limit
            }),
            prisma_1.prisma.tutorProfile.count({ where: whereClause })
        ]);
        const mappedTutors = tutors.map((t) => {
            if (t.user) {
                t.user.full_name = t.full_name || '';
                t.user.avatar_url = t.avatar_url || null;
                t.user.phone = t.phone || null;
            }
            return t;
        });
        return { tutors: mappedTutors, total };
    },
    async updateTutorVerificationStatus(tutorId, status, adminNote) {
        const profile = await prisma_1.prisma.tutorProfile.update({
            where: { tutor_id: tutorId },
            data: {
                verified_status: status,
                admin_note: status === 'rejected' ? adminNote : null
            }
        });
        // Automatically update pending certificates matching the profile status
        if (status === 'approved') {
            await prisma_1.prisma.tutorCertificate.updateMany({
                where: { tutor_id: tutorId, status: 'pending' },
                data: { status: 'approved' }
            });
        }
        else if (status === 'rejected') {
            await prisma_1.prisma.tutorCertificate.updateMany({
                where: { tutor_id: tutorId, status: 'pending' },
                data: { status: 'rejected', admin_note: adminNote }
            });
        }
        return profile;
    },
    async getTutorCertificates(tutorId) {
        return await prisma_1.prisma.tutorCertificate.findMany({
            where: { tutor_id: tutorId }
        });
    },
    async updateCertificateStatus(certId, status, adminNote, adminId) {
        const updatePayload = { status };
        if (adminNote !== undefined)
            updatePayload.admin_note = adminNote;
        if (adminId)
            updatePayload.verified_by_admin = adminId;
        return await prisma_1.prisma.tutorCertificate.update({
            where: { cert_id: certId },
            data: updatePayload
        });
    },
    // 4. Course Moderation
    async getCourses(filters) {
        const page = filters.page || 1;
        const limit = filters.limit || 10;
        const skip = (page - 1) * limit;
        const whereClause = {};
        if (filters.status) {
            whereClause.status = filters.status;
        }
        if (filters.search) {
            whereClause.OR = [
                { title: { contains: filters.search, mode: 'insensitive' } },
                { subject_relation: { name: { contains: filters.search, mode: 'insensitive' } } }
            ];
        }
        const [courses, total] = await Promise.all([
            prisma_1.prisma.course.findMany({
                where: whereClause,
                include: {
                    subject_relation: {
                        select: { name: true }
                    },
                    lessons: {
                        orderBy: { order_index: 'asc' }
                    },
                    documents: {
                        orderBy: { created_at: 'asc' }
                    },
                    tutor: {
                        include: {
                            user: {
                                select: {
                                    email: true
                                }
                            }
                        }
                    }
                },
                orderBy: { created_at: 'desc' },
                skip,
                take: limit
            }),
            prisma_1.prisma.course.count({ where: whereClause })
        ]);
        const mappedCourses = courses.map((c) => {
            if (c.tutor?.user) {
                c.tutor.user.full_name = c.tutor.full_name || '';
                c.tutor.user.avatar_url = c.tutor.avatar_url || null;
            }
            return {
                ...c,
                subject: c.subject_relation?.name || 'Môn học',
                lessons: (0, course_repository_1.sanitizeCourseLessonsForListing)(c.lessons, {
                    includeUnapproved: true,
                    canViewApprovedVideoUrl: true,
                    canViewUnapprovedVideoUrl: true
                })
            };
        });
        return { courses: mappedCourses, total };
    },
    async updateCourseStatus(courseId, status) {
        return await prisma_1.prisma.course.update({
            where: { course_id: courseId },
            data: { status }
        });
    },
    async getVideoLessons(filters) {
        const page = filters.page || 1;
        const limit = filters.limit || 10;
        const skip = (page - 1) * limit;
        const baseCourseWhere = {
            type: 'video',
            status: { not: 'archived' }
        };
        const whereClause = {
            course: baseCourseWhere
        };
        if (filters.approvalStatus &&
            ['pending', 'approved', 'rejected'].includes(filters.approvalStatus)) {
            whereClause.approval_status = filters.approvalStatus;
        }
        if (filters.courseId) {
            whereClause.course_id = filters.courseId;
        }
        if (filters.search) {
            whereClause.OR = [
                { title: { contains: filters.search, mode: 'insensitive' } },
                { course: { title: { contains: filters.search, mode: 'insensitive' } } },
                { course: { tutor: { full_name: { contains: filters.search, mode: 'insensitive' } } } }
            ];
        }
        const [lessons, total, statusGroups] = await Promise.all([
            prisma_1.prisma.courseLesson.findMany({
                where: whereClause,
                include: {
                    course: {
                        select: {
                            course_id: true,
                            title: true,
                            status: true,
                            price: true,
                            subject_relation: { select: { name: true } },
                            tutor: {
                                select: {
                                    tutor_id: true,
                                    full_name: true,
                                    verified_status: true,
                                    user: { select: { email: true } }
                                }
                            }
                        }
                    }
                },
                orderBy: [{ created_at: 'desc' }],
                skip,
                take: limit
            }),
            prisma_1.prisma.courseLesson.count({ where: whereClause }),
            prisma_1.prisma.courseLesson.groupBy({
                by: ['approval_status'],
                where: { course: baseCourseWhere },
                _count: { lesson_id: true }
            })
        ]);
        const counts = { pending: 0, approved: 0, rejected: 0 };
        for (const row of statusGroups) {
            if (row.approval_status === 'pending')
                counts.pending = row._count.lesson_id;
            if (row.approval_status === 'approved')
                counts.approved = row._count.lesson_id;
            if (row.approval_status === 'rejected')
                counts.rejected = row._count.lesson_id;
        }
        const mappedLessons = lessons.map((l) => ({
            lesson_id: l.lesson_id,
            course_id: l.course_id,
            title: l.title,
            description: l.description,
            video_url: l.video_url,
            order_index: l.order_index,
            approval_status: l.approval_status,
            rejection_reason: l.rejection_reason,
            reviewed_by: l.reviewed_by,
            reviewed_at: l.reviewed_at,
            summary_status: l.summary_status,
            has_ai_summary: Boolean(l.ai_summary),
            ai_summary: l.ai_summary ?? null,
            created_at: l.created_at,
            updated_at: l.updated_at,
            course: l.course
                ? {
                    course_id: l.course.course_id,
                    title: l.course.title,
                    status: l.course.status,
                    price: Number(l.course.price),
                    subject: l.course.subject_relation?.name || 'Môn học',
                    tutor_name: l.course.tutor?.full_name ||
                        l.course.tutor?.user?.email?.split('@')[0] ||
                        'Gia sư',
                    tutor_email: l.course.tutor?.user?.email || ''
                }
                : null
        }));
        return { lessons: mappedLessons, total, counts };
    },
    async reviewLesson(lessonId, payload) {
        return await prisma_1.prisma.courseLesson.update({
            where: { lesson_id: lessonId },
            data: {
                approval_status: payload.approvalStatus,
                rejection_reason: payload.rejectionReason,
                reviewed_by: payload.adminId || null,
                reviewed_at: new Date(),
                updated_at: new Date()
            }
        });
    },
    // 5. Payments & Payouts History
    async getTransactions(filters) {
        const page = filters.page || 1;
        const limit = filters.limit || 10;
        const skip = (page - 1) * limit;
        const whereClause = {};
        if (filters.paymentMethod === 'zalopay') {
            whereClause.payment_method = client_1.PaymentMethod.zalopay;
        }
        else if (filters.paymentMethod === 'wallet') {
            // Gộp cả các giao dịch 'mock' cũ vào bộ lọc Ví nội bộ
            whereClause.payment_method = { in: [client_1.PaymentMethod.wallet, client_1.PaymentMethod.mock] };
        }
        if (filters.status &&
            Object.values(client_1.TransactionStatus).includes(filters.status)) {
            whereClause.status = filters.status;
        }
        if (filters.search) {
            const q = filters.search.trim();
            if (q) {
                const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q);
                const orConditions = [
                    { description: { contains: q, mode: 'insensitive' } },
                    { zalopay_order_id: { contains: q, mode: 'insensitive' } },
                    { zalopay_trans_id: { contains: q, mode: 'insensitive' } },
                    { user: { email: { contains: q, mode: 'insensitive' } } },
                    { user: { student_profile: { full_name: { contains: q, mode: 'insensitive' } } } },
                    { user: { tutor_profile: { full_name: { contains: q, mode: 'insensitive' } } } },
                    { user: { admin_profile: { full_name: { contains: q, mode: 'insensitive' } } } },
                    { booking: { course: { title: { contains: q, mode: 'insensitive' } } } },
                ];
                if (isUuid) {
                    orConditions.unshift({ transaction_id: q });
                }
                whereClause.OR = orConditions;
            }
        }
        const [transactions, total] = await Promise.all([
            prisma_1.prisma.transaction.findMany({
                where: whereClause,
                include: {
                    user: {
                        select: {
                            email: true,
                            role: true,
                            student_profile: { select: { full_name: true } },
                            tutor_profile: { select: { full_name: true } },
                            admin_profile: { select: { full_name: true } }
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
                    },
                    offline_class_payment: {
                        select: {
                            type: true
                        }
                    }
                },
                orderBy: { created_at: 'desc' },
                skip,
                take: limit
            }),
            prisma_1.prisma.transaction.count({ where: whereClause })
        ]);
        const mappedTransactions = transactions.map((t) => {
            if (t.user) {
                const profile = t.user.admin_profile || t.user.student_profile || t.user.tutor_profile;
                t.user.full_name = profile?.full_name || '';
            }
            const label = (0, transactionLabel_util_1.resolveTransactionLabel)({
                category: t.category,
                direction: t.direction,
                description: t.description,
                status: t.status,
                payment_method: t.payment_method,
                booking_id: t.booking_id,
                userRole: t.user?.role,
                offlinePaymentType: t.offline_class_payment?.type,
                zalopayCallbackData: t.zalopay_callback_data,
            });
            return {
                ...t,
                category: label.category,
                direction: label.direction,
            };
        });
        return { transactions: mappedTransactions, total };
    },
    async getPayouts(filters) {
        const page = filters.page || 1;
        const limit = filters.limit || 10;
        const skip = (page - 1) * limit;
        const whereClause = {};
        if (filters.status) {
            whereClause.status = filters.status;
        }
        const [payouts, total] = await Promise.all([
            prisma_1.prisma.payout.findMany({
                where: whereClause,
                include: {
                    tutor: {
                        include: {
                            user: {
                                select: {
                                    email: true
                                }
                            }
                        }
                    }
                },
                orderBy: { created_at: 'desc' },
                skip,
                take: limit
            }),
            prisma_1.prisma.payout.count({ where: whereClause })
        ]);
        const mappedPayouts = payouts.map((p) => {
            if (p.tutor?.user) {
                p.tutor.user.full_name = p.tutor.full_name || '';
            }
            return p;
        });
        return { payouts: mappedPayouts, total };
    },
    async updatePayoutStatus(payoutId, status, adminId) {
        return await prisma_1.prisma.$transaction(async (tx) => {
            const payout = await tx.payout.findUnique({
                where: { payout_id: payoutId }
            });
            if (!payout) {
                throw new Error('Payout request not found');
            }
            // Chuyển trạng thái hợp lệ: pending ➜ processing | completed | failed; processing ➜ completed | failed.
            // (Trước đây yêu cầu đã chuyển sang processing không thể hoàn tất, tiền gia sư bị tạm giữ vĩnh viễn.)
            const allowedNext = {
                pending: ['processing', 'completed', 'failed'],
                processing: ['completed', 'failed'],
            };
            if (!(allowedNext[payout.status] || []).includes(status)) {
                throw new Error(payout.status === 'completed' || payout.status === 'failed'
                    ? 'Yêu cầu rút tiền này đã được xử lý trước đó.'
                    : `Không thể chuyển yêu cầu rút tiền từ trạng thái ${payout.status} sang ${status}.`);
            }
            const tutor = await tx.tutorProfile.findUnique({
                where: { tutor_id: payout.tutor_id }
            });
            if (!tutor) {
                throw new Error('Không tìm thấy thông tin gia sư liên quan đến yêu cầu này.');
            }
            const wallet = await tx.wallet.findUnique({
                where: { user_id: tutor.user_id }
            });
            // Nếu đang chờ duyệt thì số tiền đó phải đang nằm trong frozen_balance
            if (!wallet || Number(wallet.frozen_balance) < Number(payout.amount)) {
                throw new Error('Số dư chờ xử lý không hợp lệ hoặc đã bị thay đổi.');
            }
            // Khóa yêu cầu: chỉ chuyển khi trạng thái chưa bị Admin khác đổi (chống trừ tiền tạm giữ 2 lần)
            const claim = await tx.payout.updateMany({
                where: { payout_id: payoutId, status: payout.status },
                data: {
                    status,
                    processed_by: adminId,
                    processed_at: new Date()
                }
            });
            if (claim.count === 0) {
                throw new Error('Yêu cầu rút tiền này vừa được xử lý ở nơi khác.');
            }
            if (status === 'completed') {
                // Duyệt thành công: Trừ vĩnh viễn khỏi frozen_balance
                await tx.wallet.update({
                    where: { user_id: tutor.user_id },
                    data: { frozen_balance: { decrement: payout.amount } }
                });
            }
            else if (status === 'failed') {
                // Thất bại hoặc từ chối: Trả lại tiền vào balance từ frozen_balance
                await tx.wallet.update({
                    where: { user_id: tutor.user_id },
                    data: {
                        frozen_balance: { decrement: payout.amount },
                        balance: { increment: payout.amount }
                    }
                });
            }
            return await tx.payout.findUnique({ where: { payout_id: payoutId } });
        });
    }
};
