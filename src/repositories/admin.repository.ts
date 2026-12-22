import { prisma } from '../config/prisma';
import { UserRole, UserStatus, VerificationStatus, CourseStatus, PayoutStatus, PaymentMethod, TransactionStatus } from '@prisma/client';
import { sanitizeCourseLessonsForListing } from './course.repository';
import { withUniqueStudentCodeRetry } from '../utils/studentCode.util';
import { resolveTransactionLabel } from '../utils/transactionLabel.util';
import { getPolicySettings } from '../services/systemConfig.service';
import {
  aggregateFinancialAnalytics,
  getVietnamYearMonth,
  isPaidBooking,
  type BookingStatRecord,
  type OfflinePaymentStatRecord,
  type TransactionGatewayRecord,
  type TutorFinanceInput,
} from '../utils/adminStats.util';
import type {
  AdminDashboardStatsResponse,
  AdminStatsQuery,
  PendingActionsSummary,
  WalletLiabilitySummary,
} from '../types/adminStats.types';

function formatUserWithProfile(user: any) {
  if (!user) return user;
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

export const adminRepository = {
  // 1. Dashboard Stats (Full Financial Analytics + Period Filtering)
  async getDashboardStats(query: AdminStatsQuery = {}): Promise<AdminDashboardStatsResponse> {
    const nowVn = getVietnamYearMonth(new Date());
    const selectedYear =
      typeof query.year === 'number' && Number.isInteger(query.year) && query.year >= 2020 && query.year <= 2100
        ? query.year
        : nowVn.year;
    const selectedMonth =
      query.month === null
        ? null
        : typeof query.month === 'number' && Number.isInteger(query.month) && query.month >= 1 && query.month <= 12
          ? query.month
          : nowVn.month;

    const [
      totalStudents,
      totalTutors,
      totalCourses,
      rawBookings,
      rawOfflinePayments,
      activeOfflineClasses,
      rawTransactions,
      rawTutors,
      rawWallets,
      completedPayoutAgg,
      pendingTutors,
      pendingPayoutAgg,
      pendingVideoLessons,
      pendingClassRequests,
      pendingRefundTickets,
      policySettings,
    ] = await Promise.all([
      prisma.studentProfile.count(),
      prisma.tutorProfile.count(),
      prisma.course.count({
        where: { NOT: { status: 'archived' } },
      }),
      prisma.booking.findMany({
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
      prisma.offlineClassPayment.findMany({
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
      prisma.offlineClass.count({
        where: { status: 'ACTIVE' },
      }),
      prisma.transaction.findMany({
        select: {
          amount: true,
          payment_method: true,
          status: true,
          created_at: true,
        },
      }),
      prisma.tutorProfile.findMany({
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
      prisma.wallet.findMany({
        select: {
          balance: true,
          frozen_balance: true,
          user: {
            select: { role: true },
          },
        },
      }),
      prisma.payout.aggregate({
        where: { status: 'completed' },
        _sum: { amount: true },
      }),
      prisma.tutorProfile.count({
        where: { verified_status: 'pending' },
      }),
      prisma.payout.aggregate({
        where: { status: 'pending' },
        _count: { payout_id: true },
        _sum: { amount: true },
      }),
      prisma.courseLesson.count({
        where: { approval_status: 'pending' },
      }),
      prisma.classRequest.count({
        where: { status: 'PENDING_ADMIN' },
      }),
      prisma.refundTicket.count({
        where: { status: 'PENDING' },
      }),
      getPolicySettings(),
    ]);

    const bookingRecords: BookingStatRecord[] = rawBookings.map((b) => ({
      booking_id: b.booking_id,
      status: b.status,
      payment_status: b.payment_status,
      total_amount: Number(b.total_amount),
      platform_fee: Number(b.platform_fee),
      created_at: b.created_at,
      course_type: b.course.type,
      tutor_id: b.course.tutor_id,
    }));

    const offlinePaymentRecords: OfflinePaymentStatRecord[] = rawOfflinePayments.map((p) => ({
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

    const txRecords: TransactionGatewayRecord[] = rawTransactions.map((t) => ({
      amount: Number(t.amount),
      payment_method: t.payment_method,
      status: t.status,
      created_at: t.created_at,
    }));

    const tutorInputs: TutorFinanceInput[] = rawTutors.map((t) => ({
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
      } else if (w.user.role === 'student') {
        totalStudentBalance += bal;
      }
    }

    const walletLiability: WalletLiabilitySummary = {
      totalAvailableBalance,
      totalTutorBalance,
      totalStudentBalance,
      totalFrozenBalance,
      totalPaidOut: completedPayoutAgg._sum.amount ? Number(completedPayoutAgg._sum.amount) : 0,
    };

    const analytics = aggregateFinancialAnalytics({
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
    const paidBookings = bookingRecords.filter((b) => isPaidBooking(b)).length;
    const confirmedBookings = bookingRecords.filter((b) => b.status === 'confirmed').length;
    const completedBookings = bookingRecords.filter((b) => b.status === 'completed').length;
    const cancelledBookings = bookingRecords.filter((b) => b.status === 'cancelled').length;

    const completionRate =
      paidBookings > 0 ? Math.round((completedBookings / paidBookings) * 100) : 0;
    const paidConversionRate =
      totalBookings > 0 ? Math.round((paidBookings / totalBookings) * 100) : 0;

    const pendingActions: PendingActionsSummary = {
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
  async getUsers(filters: { search?: string; role?: string; status?: string; page: number; limit: number }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const skip = (page - 1) * limit;

    const whereClause: any = {};

    if (filters.role) {
      whereClause.role = filters.role as UserRole;
    }
    if (filters.status) {
      whereClause.status = filters.status as UserStatus;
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
      prisma.user.findMany({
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
      prisma.user.count({ where: whereClause })
    ]);

    return { users: users.map(formatUserWithProfile), total };
  },

  async updateUserStatus(userId: string, status: UserStatus) {
    return await prisma.user.update({
      where: { user_id: userId },
      data: { status }
    });
  },

  async updateUserRole(userId: string, role: UserRole) {
    const updatedUser = await prisma.user.update({
      where: { user_id: userId },
      data: { role }
    });

    // Ensure profiles are created when role changes
    if (role === 'tutor') {
      await prisma.tutorProfile.upsert({
        where: { user_id: userId },
        create: { user_id: userId },
        update: {}
      });
    } else if (role === 'student') {
      await withUniqueStudentCodeRetry((studentCode) =>
        prisma.studentProfile.upsert({
          where: { user_id: userId },
          create: { user_id: userId, student_code: studentCode },
          update: {}
        })
      );
    } else if (role === 'admin') {
      await prisma.adminProfile.upsert({
        where: { user_id: userId },
        create: { user_id: userId, full_name: 'Admin' },
        update: {}
      });
    }

    return updatedUser;
  },

  // 3. Tutor Profile & Certificate Verification
  async getTutors(filters: { verifiedStatus?: string; page: number; limit: number }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const skip = (page - 1) * limit;

    const whereClause: any = {};
    if (filters.verifiedStatus) {
      whereClause.verified_status = filters.verifiedStatus as VerificationStatus;
    }

    const [tutors, total] = await Promise.all([
      prisma.tutorProfile.findMany({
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
      prisma.tutorProfile.count({ where: whereClause })
    ]);

    const mappedTutors = tutors.map((t: any) => {
      if (t.user) {
        t.user.full_name = t.full_name || '';
        t.user.avatar_url = t.avatar_url || null;
        t.user.phone = t.phone || null;
      }
      return t;
    });

    return { tutors: mappedTutors, total };
  },

  async updateTutorVerificationStatus(tutorId: string, status: VerificationStatus, adminNote?: string) {
    const trimmedNote = adminNote?.trim() || null;
    const profile = await prisma.tutorProfile.update({
      where: { tutor_id: tutorId },
      data: {
        verified_status: status,
        admin_note: status === 'rejected' ? trimmedNote : null
      }
    });

    // Automatically approve pending certificates when the tutor profile is approved.
    // Profile rejection is decoupled from individual certificates so admin reviews certificates separately.
    if (status === 'approved') {
      await prisma.tutorCertificate.updateMany({
        where: { tutor_id: tutorId, status: 'pending' },
        data: { status: 'approved' }
      });
    }

    return profile;
  },

  async getTutorCertificates(tutorId: string) {
    return await prisma.tutorCertificate.findMany({
      where: { tutor_id: tutorId }
    });
  },

  async updateCertificateStatus(certId: string, status: VerificationStatus, adminNote?: string, adminId?: string) {
    const updatePayload: any = { status };
    if (adminNote !== undefined) updatePayload.admin_note = adminNote;
    if (adminId) updatePayload.verified_by_admin = adminId;

    return await prisma.tutorCertificate.update({
      where: { cert_id: certId },
      data: updatePayload
    });
  },

  // 4. Course Moderation
  async getCourses(filters: { search?: string; status?: string; page: number; limit: number }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const skip = (page - 1) * limit;

    const whereClause: any = {};
    if (filters.status) {
      whereClause.status = filters.status as CourseStatus;
    }
    if (filters.search) {
      whereClause.OR = [
        { title: { contains: filters.search, mode: 'insensitive' } },
        { subject_relation: { name: { contains: filters.search, mode: 'insensitive' } } }
      ];
    }

    const [courses, total] = await Promise.all([
      prisma.course.findMany({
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
      prisma.course.count({ where: whereClause })
    ]);

    const mappedCourses = courses.map((c: any) => {
      if (c.tutor?.user) {
        c.tutor.user.full_name = c.tutor.full_name || '';
        c.tutor.user.avatar_url = c.tutor.avatar_url || null;
      }
      return {
        ...c,
        subject: c.subject_relation?.name || 'Môn học',
        lessons: sanitizeCourseLessonsForListing(c.lessons, {
          includeUnapproved: true,
          canViewApprovedVideoUrl: true,
          canViewUnapprovedVideoUrl: true
        })
      };
    });

    return { courses: mappedCourses, total };
  },

  async updateCourseStatus(courseId: string, status: CourseStatus) {
    return await prisma.course.update({
      where: { course_id: courseId },
      data: { status }
    });
  },

  async getVideoLessons(filters: {
    approvalStatus?: string;
    courseId?: string;
    search?: string;
    page: number;
    limit: number;
  }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const skip = (page - 1) * limit;

    const baseCourseWhere = {
      type: 'video' as const,
      status: { not: 'archived' as const }
    };

    const whereClause: any = {
      course: baseCourseWhere
    };

    if (
      filters.approvalStatus &&
      ['pending', 'approved', 'rejected'].includes(filters.approvalStatus)
    ) {
      whereClause.approval_status = filters.approvalStatus as VerificationStatus;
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
      prisma.courseLesson.findMany({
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
      prisma.courseLesson.count({ where: whereClause }),
      prisma.courseLesson.groupBy({
        by: ['approval_status'],
        where: { course: baseCourseWhere },
        _count: { lesson_id: true }
      })
    ]);

    const counts = { pending: 0, approved: 0, rejected: 0 };
    for (const row of statusGroups) {
      if (row.approval_status === 'pending') counts.pending = row._count.lesson_id;
      if (row.approval_status === 'approved') counts.approved = row._count.lesson_id;
      if (row.approval_status === 'rejected') counts.rejected = row._count.lesson_id;
    }

    const mappedLessons = lessons.map((l: any) => ({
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
            tutor_name:
              l.course.tutor?.full_name ||
              l.course.tutor?.user?.email?.split('@')[0] ||
              'Gia sư',
            tutor_email: l.course.tutor?.user?.email || ''
          }
        : null
    }));

    return { lessons: mappedLessons, total, counts };
  },

  async reviewLesson(
    lessonId: string,
    payload: {
      approvalStatus: VerificationStatus;
      rejectionReason: string | null;
      adminId?: string;
    }
  ) {
    return await prisma.courseLesson.update({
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
  async getTransactions(filters: {
    page: number;
    limit: number;
    search?: string;
    paymentMethod?: string;
    status?: string;
  }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const skip = (page - 1) * limit;

    const whereClause: any = {};

    if (filters.paymentMethod === 'zalopay') {
      whereClause.payment_method = PaymentMethod.zalopay;
    } else if (filters.paymentMethod === 'wallet') {
      // Gộp cả các giao dịch 'mock' cũ vào bộ lọc Ví nội bộ
      whereClause.payment_method = { in: [PaymentMethod.wallet, PaymentMethod.mock] };
    }

    if (
      filters.status &&
      Object.values(TransactionStatus).includes(filters.status as TransactionStatus)
    ) {
      whereClause.status = filters.status as TransactionStatus;
    }

    if (filters.search) {
      const q = filters.search.trim();
      if (q) {
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q);
        const orConditions: any[] = [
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
      prisma.transaction.findMany({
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
      prisma.transaction.count({ where: whereClause })
    ]);

    const mappedTransactions = transactions.map((t: any) => {
      if (t.user) {
        const profile = t.user.admin_profile || t.user.student_profile || t.user.tutor_profile;
        t.user.full_name = profile?.full_name || '';
      }
      const label = resolveTransactionLabel({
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

  async getPayouts(filters: { status?: string; page: number; limit: number }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const skip = (page - 1) * limit;

    const whereClause: any = {};
    if (filters.status) {
      whereClause.status = filters.status as PayoutStatus;
    }

    const [payouts, total] = await Promise.all([
      prisma.payout.findMany({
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
      prisma.payout.count({ where: whereClause })
    ]);

    const mappedPayouts = payouts.map((p: any) => {
      if (p.tutor?.user) {
        p.tutor.user.full_name = p.tutor.full_name || '';
      }
      return p;
    });

    return { payouts: mappedPayouts, total };
  },

  async updatePayoutStatus(payoutId: string, status: PayoutStatus, adminId?: string, adminNote?: string) {
    return await (prisma as any).$transaction(async (tx: any) => {
      const payout = await tx.payout.findUnique({
        where: { payout_id: payoutId }
      });

      if (!payout) {
        throw new Error('Payout request not found');
      }

      if (payout.status !== 'pending') {
        throw new Error('Yêu cầu rút tiền này đã được xử lý trước đó.');
      }

      const trimmedNote = typeof adminNote === 'string' && adminNote.trim() ? adminNote.trim() : null;

      // Atomic claim: prevents 2 concurrent clicks from processing/refunding the same payout twice
      const claimed = await tx.payout.updateMany({
        where: { payout_id: payoutId, status: 'pending' },
        data: {
          status,
          ...(trimmedNote !== null ? { admin_note: trimmedNote } : {}),
          processed_by: adminId,
          processed_at: new Date()
        }
      });

      if (claimed.count !== 1) {
        throw new Error('Yêu cầu rút tiền này đã được xử lý trước đó.');
      }

      const tutor = await tx.tutorProfile.findUnique({
        where: { tutor_id: payout.tutor_id }
      });
      if (!tutor) {
        throw new Error('Không tìm thấy thông tin gia sư liên quan đến yêu cầu này.');
      }

      if (status === 'completed') {
        // Duyệt thành công: Trừ vĩnh viễn khỏi frozen_balance có điều kiện
        const updatedWallet = await tx.wallet.updateMany({
          where: { user_id: tutor.user_id, frozen_balance: { gte: payout.amount } },
          data: { frozen_balance: { decrement: payout.amount } }
        });
        if (updatedWallet.count !== 1) {
          throw new Error('Số dư chờ xử lý không hợp lệ hoặc đã bị thay đổi.');
        }
      } else if (status === 'failed') {
        // Thất bại hoặc từ chối: Trả lại tiền vào balance từ frozen_balance có điều kiện
        const updatedWallet = await tx.wallet.updateMany({
          where: { user_id: tutor.user_id, frozen_balance: { gte: payout.amount } },
          data: {
            frozen_balance: { decrement: payout.amount },
            balance: { increment: payout.amount }
          }
        });
        if (updatedWallet.count !== 1) {
          throw new Error('Số dư chờ xử lý không hợp lệ hoặc đã bị thay đổi.');
        }
      }

      return await tx.payout.findUnique({
        where: { payout_id: payoutId }
      });
    });
  },

  async getCommissionLogs(filters: {
    page: number;
    limit: number;
    search?: string;
    sourceType?: string;
    status?: string;
  }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const skip = (page - 1) * limit;

    const whereClause: any = {};

    if (
      filters.sourceType &&
      ['COURSE_COMMISSION', 'OFFLINE_PLACEMENT_FEE', 'REFUND_PENALTY'].includes(filters.sourceType)
    ) {
      whereClause.source_type = filters.sourceType;
    }

    if (filters.status && ['RECORDED', 'REVERSED'].includes(filters.status)) {
      whereClause.status = filters.status;
    }

    if (filters.search) {
      const q = filters.search.trim();
      if (q) {
        const cleanCode = q.replace(/^MS:\s*/i, '').trim();
        const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(q);
        const orConditions: any[] = [
          { reference_code: { contains: q, mode: 'insensitive' } },
          { description: { contains: q, mode: 'insensitive' } },
          { source_user: { email: { contains: q, mode: 'insensitive' } } },
          { source_user: { student_profile: { full_name: { contains: q, mode: 'insensitive' } } } },
          { source_user: { tutor_profile: { full_name: { contains: q, mode: 'insensitive' } } } },
          { booking: { course: { title: { contains: q, mode: 'insensitive' } } } },
          { offline_class: { class_offline_code: { contains: cleanCode, mode: 'insensitive' } } },
        ];
        if (cleanCode && cleanCode !== q) {
          orConditions.push({ reference_code: { contains: cleanCode, mode: 'insensitive' } });
        }
        if (isUuid) {
          orConditions.unshift({ log_id: q }, { booking_id: q }, { offline_class_id: q });
        }
        whereClause.OR = orConditions;
      }
    }

    const [logs, total, groupedSummary, reversedCount] = await Promise.all([
      (prisma as any).platformCommissionLog.findMany({
        where: whereClause,
        include: {
          source_user: {
            select: {
              user_id: true,
              email: true,
              role: true,
              student_profile: { select: { full_name: true, student_code: true } },
              tutor_profile: { select: { full_name: true, tutor_code: true } },
              admin_profile: { select: { full_name: true } },
            },
          },
          booking: {
            select: {
              booking_id: true,
              course: { select: { title: true, type: true } },
            },
          },
          offline_class: {
            select: {
              class_id: true,
              class_offline_code: true,
              student_name: true,
            },
          },
        },
        orderBy: [{ occurred_at: 'desc' }, { created_at: 'desc' }],
        skip,
        take: limit,
      }),
      (prisma as any).platformCommissionLog.count({ where: whereClause }),
      (prisma as any).platformCommissionLog.groupBy({
        by: ['source_type'],
        where: { status: 'RECORDED' },
        _sum: { commission_amount: true },
        _count: { log_id: true },
      }),
      (prisma as any).platformCommissionLog.count({ where: { status: 'REVERSED' } }),
    ]);

    const summary = {
      totalRecorded: 0,
      courseCommission: 0,
      offlineCommission: 0,
      penaltyRevenue: 0,
      recordedCount: 0,
      reversedCount,
    };

    for (const row of groupedSummary || []) {
      const amt = Number(row._sum?.commission_amount || 0);
      const cnt = Number(row._count?.log_id || 0);
      summary.totalRecorded += amt;
      summary.recordedCount += cnt;
      if (row.source_type === 'COURSE_COMMISSION') summary.courseCommission = amt;
      if (row.source_type === 'OFFLINE_PLACEMENT_FEE') summary.offlineCommission = amt;
      if (row.source_type === 'REFUND_PENALTY') summary.penaltyRevenue = amt;
    }

    const mappedLogs = (logs || []).map((item: any) => {
      const user = item.source_user;
      const fullName =
        user?.tutor_profile?.full_name ||
        user?.student_profile?.full_name ||
        user?.admin_profile?.full_name ||
        '';
      const userCode =
        user?.tutor_profile?.tutor_code ||
        user?.student_profile?.student_code ||
        null;

      return {
        log_id: item.log_id,
        source_type: item.source_type,
        status: item.status,
        booking_id: item.booking_id,
        offline_class_id: item.offline_class_id,
        refund_ticket_id: item.refund_ticket_id,
        reference_code: item.reference_code,
        gross_amount: Number(item.gross_amount || 0),
        commission_rate: Number(item.commission_rate || 0),
        commission_amount: Number(item.commission_amount || 0),
        description: item.description,
        reversed_at: item.reversed_at,
        reversed_reason: item.reversed_reason,
        occurred_at: item.occurred_at,
        created_at: item.created_at,
        source_user: user
          ? {
              user_id: user.user_id,
              email: user.email,
              role: user.role,
              full_name: fullName,
              code: userCode,
            }
          : null,
        course_title: item.booking?.course?.title || null,
        course_type: item.booking?.course?.type || null,
        class_offline_code: item.offline_class?.class_offline_code || null,
      };
    });

    return { logs: mappedLogs, total, summary };
  }
};
