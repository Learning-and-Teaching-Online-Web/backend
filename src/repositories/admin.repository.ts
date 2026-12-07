import { prisma } from '../config/prisma';
import { UserRole, UserStatus, VerificationStatus, CourseStatus, PayoutStatus } from '@prisma/client';
import { sanitizeCourseLessonsForListing } from './course.repository';
import { withUniqueStudentCodeRetry } from '../utils/studentCode.util';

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
  // 1. Dashboard Stats
  async getDashboardStats() {
    const totalStudents = await prisma.studentProfile.count();
    const totalTutors = await prisma.tutorProfile.count();
    const totalCourses = await prisma.course.count({
      where: { NOT: { status: 'archived' } }
    });

    const revenueResult = await prisma.booking.aggregate({
      where: { status: { in: ['confirmed', 'completed'] } },
      _sum: { total_amount: true }
    });
    const bookingRevenue = revenueResult._sum.total_amount ? Number(revenueResult._sum.total_amount) : 0;

    // Tính thêm hoa hồng nhận lớp offline từ bảng transactions
    const commissionRevenueResult = await prisma.transaction.aggregate({
      where: {
        status: 'success',
        description: { contains: 'Phí nhận lớp', mode: 'insensitive' }
      },
      _sum: { amount: true }
    });
    const commissionRevenue = commissionRevenueResult._sum.amount ? Number(commissionRevenueResult._sum.amount) : 0;

    const totalRevenue = bookingRevenue + commissionRevenue;

    const topTutors = await prisma.tutorProfile.findMany({
      orderBy: { rating: 'desc' },
      take: 5,
      include: {
        user: {
          select: {
            email: true
          }
        }
      }
    });

    const totalBookings = await prisma.booking.count();
    const completedBookings = await prisma.booking.count({
      where: { status: 'completed' }
    });
    const cancelledBookings = await prisma.booking.count({
      where: { status: 'cancelled' }
    });

    const completionRate = totalBookings > 0
      ? Math.round((completedBookings / totalBookings) * 100)
      : 0;

    return {
      totalStudents,
      totalTutors,
      totalCourses,
      totalRevenue,
      completionRate,
      bookingStats: {
        total: totalBookings,
        completed: completedBookings,
        cancelled: cancelledBookings
      },
      topTutors: topTutors.map(t => ({
        tutor_id: t.tutor_id,
        name: t.full_name || t.user?.email || 'N/A',
        email: t.user?.email || 'N/A',
        avatar_url: t.avatar_url || null,
        rating: t.rating ? Number(t.rating) : 0,
        experience_years: t.experience_years || 0
      }))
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
    const profile = await prisma.tutorProfile.update({
      where: { tutor_id: tutorId },
      data: {
        verified_status: status,
        admin_note: status === 'rejected' ? adminNote : null
      }
    });

    // Automatically update pending certificates matching the profile status
    if (status === 'approved') {
      await prisma.tutorCertificate.updateMany({
        where: { tutor_id: tutorId, status: 'pending' },
        data: { status: 'approved' }
      });
    } else if (status === 'rejected') {
      await prisma.tutorCertificate.updateMany({
        where: { tutor_id: tutorId, status: 'pending' },
        data: { status: 'rejected', admin_note: adminNote }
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
  async getTransactions(filters: { search?: string; page: number; limit: number }) {
    const page = filters.page || 1;
    const limit = filters.limit || 10;
    const skip = (page - 1) * limit;

    const whereClause: any = {};
    const search = filters.search?.trim();
    if (search) {
      const pattern = `%${search}%`;
      const matchedRows = await prisma.$queryRaw<Array<{ transaction_id: string }>>`
        SELECT transaction_id::text
        FROM transactions
        WHERE transaction_id::text ILIKE ${pattern}
           OR COALESCE(zalopay_order_id, '') ILIKE ${pattern}
           OR COALESCE(zalopay_trans_id, '') ILIKE ${pattern}
      `;
      whereClause.transaction_id = {
        in: matchedRows.map((r) => r.transaction_id)
      };
    }

    const [transactions, total] = await Promise.all([
      prisma.transaction.findMany({
        where: whereClause,
        include: {
          user: {
            select: {
              email: true,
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
      return t;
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

  async updatePayoutStatus(payoutId: string, status: PayoutStatus, adminId?: string) {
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

      if (status === 'completed') {
        // Duyệt thành công: Trừ vĩnh viễn khỏi frozen_balance
        await tx.wallet.update({
          where: { user_id: tutor.user_id },
          data: { frozen_balance: { decrement: payout.amount } }
        });
      } else if (status === 'failed') {
        // Thất bại hoặc từ chối: Trả lại tiền vào balance từ frozen_balance
        await tx.wallet.update({
          where: { user_id: tutor.user_id },
          data: { 
            frozen_balance: { decrement: payout.amount },
            balance: { increment: payout.amount }
          }
        });
      }

      const updatedPayout = await tx.payout.update({
        where: { payout_id: payoutId },
        data: {
          status,
          processed_by: adminId,
          processed_at: new Date()
        }
      });

      return updatedPayout;
    });
  }
};
