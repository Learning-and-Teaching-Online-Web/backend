import { prisma } from '../config/prisma';
import { supabaseAdmin } from '../config/supabase';
import { GradeLevel } from '@prisma/client';
import { resolveTransactionLabel } from '../utils/transactionLabel.util';
import { computePercentAmount, getPolicySettings } from '../services/systemConfig.service';
import { platformCommissionService } from '../services/platformCommission.service';

function mapGradeIdsToEnums(ids: any[]): GradeLevel[] {
  if (!Array.isArray(ids)) return [];
  return ids.map((id: any) => {
    const str = String(id).trim();
    if (Object.values(GradeLevel).includes(str as GradeLevel)) return str as GradeLevel;
    const match = str.match(/(\d+)/);
    if (match) {
      const key = `grade_${match[1]}` as keyof typeof GradeLevel;
      if (key in GradeLevel) return GradeLevel[key];
    }
    return null;
  }).filter(Boolean) as GradeLevel[];
}

function formatTutorUser(tutor: any) {
  if (!tutor) return tutor;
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


export const tutorRepository = {

  async findByUserId(userId: string) {
    const data = await prisma.tutorProfile.findUnique({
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

  async findById(tutorId: string) {
    const data = await prisma.tutorProfile.findUnique({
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

    if (!data) return null;

    const result = formatTutorUser(data);

    // Lấy danh sách các lớp offline (ClassRequest & OfflineClass) từ database
    try {
      const tutorCode = (result as any).tutor_code;
      const [requests, activeOfflineClasses] = await Promise.all([
        prisma.classRequest.findMany({
          where: {
            OR: [
              ...(tutorCode ? [{ selected_tutor_code: { equals: tutorCode, mode: 'insensitive' as const } }] : []),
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
        prisma.offlineClass.findMany({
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
      (result as any).offline_classes = [...(activeOfflineClasses || []), ...(requests || [])];
    } catch (err) {
      console.error('Error fetching offline classes for tutor:', err);
      (result as any).offline_classes = [];
    }

    return result;
  },

  async findAll() {
    const data = await prisma.tutorProfile.findMany({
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

    return (data || []).map(formatTutorUser);
  },

  // Calculate statistics for the Tutor Dashboard
  async getStats(tutorId: string) {
    const coursesCount = await prisma.course.count({
      where: {
        tutor_id: tutorId,
        NOT: { status: 'archived' }
      }
    });

    const bookings = await prisma.booking.findMany({
      where: {
        course: { tutor_id: tutorId }
      }
    });

    // Count unique student profiles with successful/confirmed bookings
    const uniqueStudents = new Set(
      bookings
        .filter((b: any) => ['confirmed', 'completed'].includes(b.status))
        .map((b: any) => b.student_id)
    );

    // Sum total earnings (total amount of confirmed/completed bookings)
    const totalEarnings = bookings
      .filter((b: any) => ['confirmed', 'completed'].includes(b.status))
      .reduce((sum: number, b: any) => sum + Number(b.total_amount) * 0.9, 0); // 10% platform fee deducted

    const tutor = await prisma.tutorProfile.findUnique({
      where: { tutor_id: tutorId },
      select: { rating: true }
    });

    const activeSchedulesCount = await prisma.courseSchedule.count({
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
  async getBookings(tutorId: string) {
    const bookings = await (prisma as any).booking.findMany({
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

    return bookings.map((b: any) => {
      if (b.student?.user) {
        b.student.user.full_name = b.student.full_name || '';
        b.student.user.avatar_url = b.student.avatar_url || null;
        b.student.user.student_code = b.student.student_code || null;
      }
      return b;
    });
  },

  // Update a student booking status and optionally lock schedule (atomic against double-click)
  async updateBookingStatus(bookingId: string, status: 'confirmed' | 'cancelled' | any) {
    const policy = status === 'confirmed' ? await getPolicySettings() : null;

    return await (prisma as any).$transaction(async (tx: any) => {
      const booking = await tx.booking.findUnique({
        where: { booking_id: bookingId },
        include: {
          course: { select: { tutor_id: true, title: true } },
          student: { select: { user_id: true } }
        }
      });
      if (!booking) throw new Error('Không tìm thấy lượt đặt lớp này');

      const totalAmount = Number(booking.total_amount || 0);
      const platformFee =
        status === 'confirmed' && policy
          ? computePercentAmount(totalAmount, policy.platformFeePercent)
          : Number(booking.platform_fee || 0);

      const allowedSourceStatuses =
        status === 'confirmed' ? ['pending'] : ['pending', 'confirmed'];

      const claimed = await tx.booking.updateMany({
        where: {
          booking_id: bookingId,
          status: { in: allowedSourceStatuses }
        },
        data: {
          status,
          ...(status === 'confirmed' ? { platform_fee: platformFee } : {}),
          updated_at: new Date()
        }
      });

      if (claimed.count !== 1) {
        throw new Error('Yêu cầu đặt lớp này đã được xử lý trước đó.');
      }

      // If confirmed, lock schedule and credit tutor wallet once
      if (status === 'confirmed') {
        if (booking.schedule_id) {
          await tx.courseSchedule.update({
            where: { schedule_id: booking.schedule_id },
            data: { booked_count: { increment: 1 } }
          });
        }

        const tutor = await tx.tutorProfile.findUnique({
          where: { tutor_id: booking.course.tutor_id },
          select: { user_id: true }
        });

        if (tutor) {
          const netAmount = Math.max(0, totalAmount - platformFee);
          const courseTitle = booking.course?.title || 'Khóa học';
          const feePercent = policy?.platformFeePercent ?? 10;

          await tx.wallet.upsert({
            where: { user_id: tutor.user_id },
            create: { user_id: tutor.user_id, balance: netAmount },
            update: { balance: { increment: netAmount } }
          });

          await tx.transaction.create({
            data: {
              booking_id: bookingId,
              user_id: tutor.user_id,
              amount: netAmount,
              category: 'course_earning',
              direction: 'credit',
              description: `Nhận học phí khóa học: ${courseTitle} (đã khấu trừ ${feePercent}% phí nền tảng)`,
              status: 'success',
              payment_method: 'wallet',
              paid_at: new Date()
            }
          });

          // Record platform commission log inside the same atomic transaction
          if (platformFee > 0) {
            await platformCommissionService.recordCourseCommission(tx, {
              bookingId,
              sourceUserId: booking.student?.user_id || null,
              courseTitle,
              grossAmount: totalAmount,
              commissionAmount: platformFee,
              commissionRate: feePercent,
              occurredAt: new Date(),
            });
          }
        }
      } else if (status === 'cancelled') {
        if (booking.schedule_id && booking.status === 'confirmed') {
          await tx.courseSchedule.update({
            where: { schedule_id: booking.schedule_id },
            data: { booked_count: { decrement: 1 } }
          });
        }
      }

      return await tx.booking.findUnique({
        where: { booking_id: bookingId }
      });
    });
  },

  // Fetch reviews left for this tutor
  async getReviews(tutorId: string) {
    const reviews = await prisma.review.findMany({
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

    return reviews.map((r: any) => {
      if (r.student?.user) {
        r.student.user.full_name = r.student.full_name || '';
        r.student.user.avatar_url = r.student.avatar_url || null;
        r.student.user.student_code = r.student.student_code || null;
      }
      return r;
    });
  },

  // Fetch wallet balance and combined transaction log
  async getWallet(userId: string, tutorId: string) {
    const wallet = await prisma.wallet.findUnique({
      where: { user_id: userId }
    });

    // Get course enrollment & wallet transactions
    const [walletTransactions, payouts, completedRefundTickets] = await Promise.all([
      prisma.transaction.findMany({
        where: { user_id: userId },
        include: {
          offline_class_payment: {
            select: { type: true }
          },
          booking: {
            select: {
              cancelled_reason: true,
              course: { select: { title: true } }
            }
          }
        },
        orderBy: { created_at: 'desc' }
      }),
      prisma.payout.findMany({
        where: { tutor_id: tutorId },
        orderBy: { created_at: 'desc' }
      }),
      (prisma as any).refundTicket.findMany({
        where: {
          offline_class: { tutor_id: tutorId },
          status: 'COMPLETED',
          admin_note: { not: null }
        },
        select: {
          admin_note: true,
          processed_at: true,
          tutor_refund_amount: true,
          offline_class: { select: { class_offline_code: true } }
        }
      })
    ]);

    const resolveFallbackAdminNote = (tx: any, category: string): string | null => {
      if (tx.admin_note && String(tx.admin_note).trim()) {
        return String(tx.admin_note).trim();
      }
      // Fallback cho dữ liệu lịch sử: thu hồi khóa học -> lấy cancelled_reason của booking
      if ((category === 'clawback' || category === 'refund') && tx.booking?.cancelled_reason) {
        return String(tx.booking.cancelled_reason).trim();
      }
      // Fallback cho dữ liệu lịch sử: hoàn phí lớp Offline 7 ngày -> khớp theo mã lớp trong mô tả hoặc số tiền + thời điểm
      if (category === 'refund' && Array.isArray(completedRefundTickets) && completedRefundTickets.length > 0) {
        const desc = String(tx.description || '');
        const matched = completedRefundTickets.find((t: any) => {
          const code = t.offline_class?.class_offline_code ? String(t.offline_class.class_offline_code).trim() : '';
          if (code && desc.includes(code)) return true;
          const sameAmount = Math.abs(Number(t.tutor_refund_amount || 0) - Number(tx.amount || 0)) < 1;
          const tTime = t.processed_at ? new Date(t.processed_at).getTime() : 0;
          const txTime = new Date(tx.paid_at || tx.created_at).getTime();
          return sameAmount && tTime > 0 && Math.abs(tTime - txTime) <= 60_000;
        });
        if (matched?.admin_note && String(matched.admin_note).trim()) {
          return String(matched.admin_note).trim();
        }
      }
      return null;
    };

    // Format transaction structure to align with UI expectations
    const formattedTransactions = [
      ...walletTransactions.map((tx: any) => {
        const label = resolveTransactionLabel({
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
        const fallbackCourseTitle = tx.booking?.course?.title;
        const resolvedDescription =
          (tx.description && String(tx.description).trim()) ||
          (fallbackCourseTitle ? `Nhận học phí khóa học: ${fallbackCourseTitle}` : 'Học phí nhận từ học sinh');
        return {
          transaction_id: tx.transaction_id,
          type: (isExpense ? 'expense' : 'earning') as any,
          category: label.category,
          direction: label.direction,
          amount: Number(tx.amount),
          payment_method: tx.payment_method || 'wallet',
          zalopay_order_id: tx.zalopay_order_id || null,
          zalopay_trans_id: tx.zalopay_trans_id || null,
          status: (tx.status === 'success' || tx.status === 'refunded') ? (tx.status as any) : tx.status === 'pending' ? ('pending' as const) : ('failed' as const),
          description: resolvedDescription,
          admin_note: resolveFallbackAdminNote(tx, label.category),
          paid_at: tx.paid_at || null,
          created_at: tx.created_at
        };
      }),
      ...payouts.map((po: any) => ({
        transaction_id: po.payout_id,
        type: 'withdrawal' as const,
        category: 'withdrawal' as const,
        direction: 'debit' as const,
        amount: Number(po.amount),
        payment_method: 'wallet',
        zalopay_order_id: null,
        zalopay_trans_id: null,
        status: po.status === 'completed' ? ('success' as const) : po.status === 'pending' ? ('pending' as const) : ('failed' as const),
        description: `Rút tiền về ${po.bank_name || 'Ngân hàng'} (${po.bank_account || ''})`,
        admin_note: po.admin_note ? String(po.admin_note).trim() : null,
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
  async withdrawFunds(userId: string, tutorId: string, amount: number, bankName: string, bankAccount: string) {
    return await (prisma as any).$transaction(async (tx: any) => {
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
  async getMyProfile(userId: string) {
    const includeClause = {
      certificates: {
        orderBy: { created_at: 'desc' as const }
      },
      available_times: true,
      user: {
        select: {
          email: true
        }
      }
    };

    let profile = await prisma.tutorProfile.findUnique({
      where: { user_id: userId },
      include: includeClause
    });

    if (!profile) {
      const generatedCode = `GS${Math.floor(1000 + Math.random() * 9000)}`;
      // Auto-create tutor profile if missing for tutor role
      profile = await prisma.tutorProfile.create({
        data: {
          user_id: userId,
          tutor_code: generatedCode,
          verified_status: 'pending'
        },
        include: includeClause
      });
    } else if (!profile.tutor_code) {
      const generatedCode = `GS${Math.floor(1000 + Math.random() * 9000)}`;
      profile = await prisma.tutorProfile.update({
        where: { user_id: userId },
        data: { tutor_code: generatedCode },
        include: includeClause
      });
    }

    return formatTutorUser(profile);
  },

  // Update tutor profile fields
  async updateMyProfile(userId: string, data: {
    fullName?: string;
    phone?: string;
    avatarUrl?: string;
    hometown?: string;
    current_address?: string;
    id_card_front_url?: string;
    university?: string;
    major?: string;
    graduation_year?: number;
    current_role?: string;
    grades?: any;
    grade_ids?: string[];
    available_times?: any;
    min_salary_requirement?: string;
    experience_years?: number;
    teaching_mode?: any;
    skipResubmit?: boolean;
  }) {
    const tutor = await this.getMyProfile(userId);

    const updatePayload: any = {};
    if (data.fullName !== undefined || (data as any).full_name !== undefined) {
      updatePayload.full_name = data.fullName || (data as any).full_name;
    }
    if (data.phone !== undefined) updatePayload.phone = data.phone;
    if (data.avatarUrl !== undefined || (data as any).avatar_url !== undefined) {
      updatePayload.avatar_url = data.avatarUrl || (data as any).avatar_url;
    }
    if ((data as any).dateOfBirth !== undefined || (data as any).date_of_birth !== undefined) {
      const dob = (data as any).dateOfBirth || (data as any).date_of_birth;
      updatePayload.date_of_birth = dob ? new Date(dob) : null;
    }
    if ((data as any).gender !== undefined) updatePayload.gender = (data as any).gender;
    if (data.hometown !== undefined) updatePayload.hometown = data.hometown;
    if (data.current_address !== undefined || (data as any).currentAddress !== undefined) {
      updatePayload.current_address = data.current_address || (data as any).currentAddress;
    }
    if (data.id_card_front_url !== undefined) updatePayload.id_card_front_url = data.id_card_front_url;
    if (data.university !== undefined) updatePayload.university = data.university;
    if (data.major !== undefined) updatePayload.major = data.major;
    if (data.graduation_year !== undefined || (data as any).graduationYear !== undefined) {
      updatePayload.graduation_year = Number(data.graduation_year || (data as any).graduationYear);
    }
    if (data.current_role !== undefined || (data as any).currentRole !== undefined) {
      updatePayload.current_role = data.current_role || (data as any).currentRole;
    }

    if (data.min_salary_requirement !== undefined || (data as any).minSalaryRequirement !== undefined) {
      updatePayload.min_salary_requirement = data.min_salary_requirement || (data as any).minSalaryRequirement;
    }
    if (data.experience_years !== undefined || (data as any).experienceYears !== undefined) {
      updatePayload.experience_years = Number(data.experience_years ?? (data as any).experienceYears);
    }
    if (data.teaching_mode !== undefined || (data as any).teachingMode !== undefined) {
      updatePayload.teaching_mode = data.teaching_mode || (data as any).teachingMode;
    }

    if (tutor.verified_status === 'rejected' && !data.skipResubmit) {
      updatePayload.verified_status = 'pending';
      updatePayload.admin_note = null;
    }

    // Xử lý lưu các khối lớp nhận dạy vào mảng grade_levels (GradeLevel[])
    const gradeIds = data.grade_ids || (Array.isArray(data.grades) ? data.grades : undefined);
    if (gradeIds !== undefined && Array.isArray(gradeIds)) {
      updatePayload.grade_levels = mapGradeIdsToEnums(gradeIds);
    }

    // Xử lý lưu các khung giờ rảnh dạy vào bảng tutor_available_times
    const availableTimes = data.available_times || (data as any).availableTimes;
    if (availableTimes !== undefined && Array.isArray(availableTimes)) {
      await prisma.tutorAvailableTime.deleteMany({
        where: { tutor_id: tutor.tutor_id }
      });

      if (availableTimes.length > 0) {
        await prisma.tutorAvailableTime.createMany({
          data: availableTimes.map((item: any) => ({
            tutor_id: tutor.tutor_id,
            day_of_week: item.day_of_week || item.dayOfWeek,
            time_slot: item.time_slot || item.timeSlot
          }))
        });
      }
    }

    const updatedProfile = await prisma.tutorProfile.update({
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
  async addCertificate(tutorId: string, data: {
    title: string;
    file_url?: string;
    file_base64?: string;
    file_name?: string;
    file_type?: string;
    issued_by?: string;
    issued_date?: string;
    expiry_date?: string;
  }) {
    let finalFileUrl = data.file_url || '';

    // Upload base64 file to Supabase Storage bucket 'certificates' if base64 provided
    if (data.file_base64) {
      try {
        // Ensure 'certificates' bucket exists
        try {
          await supabaseAdmin.storage.createBucket('certificates', { public: true });
        } catch (_) {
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

        const { error: uploadError } = await supabaseAdmin.storage
          .from('certificates')
          .upload(storagePath, buffer, {
            contentType,
            upsert: true
          });

        if (uploadError) {
          console.error('Error uploading certificate to Supabase Storage:', uploadError);
          throw new Error(`Tải file lên Supabase Storage thất bại: ${uploadError.message}`);
        }

        const { data: urlData } = supabaseAdmin.storage
          .from('certificates')
          .getPublicUrl(storagePath);

        finalFileUrl = urlData.publicUrl;
      } catch (err: any) {
        console.error('Supabase storage process error:', err);
        throw new Error(err.message || 'Lỗi xử lý file chứng chỉ');
      }
    }

    if (!finalFileUrl) {
      throw new Error('Vui lòng chọn tệp chứng chỉ để tải lên.');
    }

    const cert = await prisma.tutorCertificate.create({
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
    await prisma.tutorProfile.updateMany({
      where: { tutor_id: tutorId, verified_status: 'rejected' },
      data: { verified_status: 'pending', admin_note: null }
    });

    return cert;
  },

  // Delete certificate
  async deleteCertificate(tutorId: string, certId: string) {
    const cert = await prisma.tutorCertificate.findFirst({
      where: { cert_id: certId, tutor_id: tutorId }
    });
    if (!cert) throw new Error('Không tìm thấy bằng cấp/chứng chỉ này');

    await prisma.tutorCertificate.delete({
      where: { cert_id: certId }
    });

    return true;
  },

  // Get ClassSessions from course_schedules for Tutor SchedulesTab
  async getClassSessions(tutorId: string) {
    const schedules = await (prisma.courseSchedule as any).findMany({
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

    return schedules.map((s: any) => {
      const activeBookings = s.course?.bookings || [];
      const students: string[] = Array.from(
        new Set(
          activeBookings.map(
            (b: any) => b.student?.full_name || b.student?.user?.email || 'Học viên'
          )
        )
      );
      const uniqueStudentDetails = new Map<string, { student_code: string | null; full_name: string }>();
      for (const b of activeBookings) {
        const st = b.student;
        if (!st) continue;
        const key: string = st.student_id || st.student_code || st.user?.email || st.full_name || 'student';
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

