import { bookingRepository } from '../repositories/booking.repository';
import { courseRepository } from '../repositories/course.repository';
import { userRepository } from '../repositories/user.repository';
import { prisma } from '../config/prisma';
import { computePercentAmount, getPolicySettings } from './systemConfig.service';
import { findScheduleOverlap } from './course.service';

export function computeEnrolledCourseProgress(
  b: any,
  completedLessonIds: ReadonlySet<string>
): { completed_sessions: number; total_sessions: number; progress: number } {
  const schedules = Array.isArray(b.course?.schedules) ? b.course.schedules : [];
  const lessons = Array.isArray(b.course?.lessons) ? b.course.lessons : [];
  const isActiveBooking = b.status === 'confirmed' || b.status === 'completed';
  const courseType = b.course?.type || 'online';

  if (courseType === 'video' || courseType === 'offline') {
    const totalSessions = lessons.length;
    const completedSessions = lessons.filter((l: any) => completedLessonIds.has(l.lesson_id)).length;
    const progress = totalSessions > 0
      ? Math.round((completedSessions / totalSessions) * 10000) / 100
      : 0;
    return {
      completed_sessions: completedSessions,
      total_sessions: totalSessions,
      progress
    };
  }

  const totalSessions = schedules.length || Number(b.course?.total_sessions) || 0;
  let completedSessions = 0;
  let progress = 0;

  if (courseType === 'online' && schedules.length > 0) {
    completedSessions = isActiveBooking
      ? schedules.filter((s: any) => s.status === 'completed').length
      : 0;
    progress = totalSessions > 0
      ? Math.round((completedSessions / totalSessions) * 10000) / 100
      : 0;
  } else if (b.status === 'completed') {
    completedSessions = totalSessions;
    progress = totalSessions > 0 ? 100 : 0;
  }

  return {
    completed_sessions: completedSessions,
    total_sessions: totalSessions,
    progress
  };
}

export const bookingService = {
  // Create a new booking (Supports Online & Offline courses)
  async createBooking(userId: string, courseId: string, scheduleId?: string, notes?: string) {
    // 0. Check user role permissions
    const user = await userRepository.findById(userId);
    if (user.role === 'admin') {
      throw new Error('Tài khoản Quản trị viên (Admin) không thể đăng ký khóa học');
    }
    if (user.role === 'tutor') {
      throw new Error('Tài khoản Gia sư không thể đăng ký khóa học. Vui lòng sử dụng tài khoản Học viên');
    }

    // 1. Get or create student profile
    let student = await bookingRepository.findStudentProfileByUserId(userId);
    if (!student) {
      student = await bookingRepository.createStudentProfile(userId);
    }

    // 2. Find course details
    const course = await courseRepository.findById(courseId);
    if (!course) {
      throw new Error('Không tìm thấy khóa học này');
    }

    if (course.status !== 'published') {
      throw new Error('Khóa học này hiện chưa mở bán công khai để đăng ký');
    }

    if (course.tutor?.user?.status && course.tutor.user.status !== 'active') {
      throw new Error('Tài khoản gia sư của khóa học này hiện đang bị khóa, tạm thời không thể đăng ký.');
    }

    if (course.type === 'video') {
      const approvedCount = Array.isArray(course.lessons)
        ? course.lessons.filter((l: any) => (l.approval_status ?? 'approved') === 'approved').length
        : 0;
      if (approvedCount === 0) {
        throw new Error('Khóa học Video này chưa có bài giảng nào được Admin phê duyệt để mở bán');
      }
    }

    let finalScheduleId = scheduleId || null;

    // 3. Resolve and validate schedule if passed
    if (finalScheduleId) {
      const schedules = course.schedules || [];
      const schedule = schedules.find((s: any) => s.schedule_id === finalScheduleId);
      if (schedule && (schedule.booked_count >= schedule.max_slot || schedule.status === 'completed')) {
        throw new Error('Lịch học này đã đủ số lượng học viên hoặc đã kết thúc');
      }
    }

    // 4. Check if already enrolled in course
    const existingBooking = await bookingRepository.findByStudentIdAndCourse(student.student_id, courseId);
    if (existingBooking) {
      throw new Error('Bạn đã đăng ký khóa học này rồi');
    }

    // 4.5. Check schedule overlap against student's other active online courses
    if (course.type === 'online' && Array.isArray(course.schedules) && course.schedules.length > 0) {
      const targetSchedules = finalScheduleId
        ? course.schedules.filter((s: any) => s.schedule_id === finalScheduleId && s.status !== 'cancelled')
        : course.schedules.filter((s: any) => s.status !== 'cancelled');

      if (targetSchedules.length > 0) {
        const studentSchedules = await bookingRepository.findActiveOnlineSchedulesByStudentId(student.student_id);
        const conflict = findScheduleOverlap(targetSchedules, studentSchedules);
        if (conflict) {
          const dd = String(conflict.candidateStart.getDate()).padStart(2, '0');
          const mm = String(conflict.candidateStart.getMonth() + 1).padStart(2, '0');
          const yyyy = conflict.candidateStart.getFullYear();
          const hh = String(conflict.candidateStart.getHours()).padStart(2, '0');
          const mi = String(conflict.candidateStart.getMinutes()).padStart(2, '0');
          const err: any = new Error(
            `Lịch học khóa này bị trùng vào lúc ${hh}:${mi} ngày ${dd}/${mm}/${yyyy} với khóa học "${conflict.courseTitle}" bạn đã đăng ký`
          );
          err.statusCode = 409;
          throw err;
        }
      }
    }

    // 5. Build payload
    const bookingPayload: any = {
      student_id: student.student_id,
      course_id: courseId,
      status: 'pending', // MVP: Tutor must manually approve
      payment_status: 'unpaid', // MVP: Payment pending
      total_amount: Number(course.price),
      currency: 'VND',
      notes: notes || ''
    };

    // 6. Insert booking
    let booking;
    try {
      booking = await bookingRepository.insert(bookingPayload);
    } catch (insertError: any) {
      console.error("Failed to insert booking:", insertError);
      throw new Error(`Lỗi khi tạo đăng ký: ${insertError.message || insertError}`);
    }

    // 7. Mark schedule as booked if specific schedule was passed
    if (finalScheduleId) {
      try {
        await bookingRepository.markScheduleBooked(finalScheduleId, true);
      } catch (schedError: any) {
        console.error("Warning: Failed to mark schedule as booked:", schedError);
      }
    }

    return booking;
  },

  // Auto-generate ClassSessions for Online Course when Tutor approves booking
  async generateClassSessionsForBooking(bookingId: string) {
    const booking = await prisma.booking.findUnique({
      where: { booking_id: bookingId },
      include: {
        course: {
          include: { schedules: { orderBy: { start_time: 'asc' } } }
        }
      }
    });

    if (!booking || !booking.course) return;
    
    const course = booking.course;
    
    if (course.type === 'online' && course.start_date) {
      const schedules = course.schedules || [];
      const classSessions = [];
      const startDate = new Date(course.start_date);
      const endTimes = schedules.map((s: any) => new Date(s.end_time).getTime());
      const endDate = endTimes.length > 0 ? new Date(Math.max(...endTimes)) : new Date(startDate);
      
      let curr = new Date(startDate);
      let sessionCount = 0;
      const totalSessions = course.total_sessions || 999; 

      while (curr <= endDate && sessionCount < totalSessions) {
        const dayOfWeek = curr.getDay(); 
        
        const matchingSchedules = schedules.filter((s: any) => s.day_of_week === dayOfWeek && s.is_recurring);
        
        for (const sched of matchingSchedules) {
          if (sessionCount >= totalSessions) break;
          
          const schedStart = new Date(sched.start_time);
          const schedEnd = new Date(sched.end_time);
          
          const actualStart = new Date(curr);
          actualStart.setHours(schedStart.getHours(), schedStart.getMinutes(), 0, 0);
          
          const actualEnd = new Date(curr);
          actualEnd.setHours(schedEnd.getHours(), schedEnd.getMinutes(), 0, 0);
          
          classSessions.push({
            booking_id: booking.booking_id,
            room_id: `room_${booking.booking_id}_${sessionCount + 1}`,
            title: `Buổi ${sessionCount + 1}`,
            scheduled_start: actualStart,
            scheduled_end: actualEnd,
            status: 'scheduled'
          });
          
          sessionCount++;
        }
        curr.setDate(curr.getDate() + 1);
      }

      if (classSessions.length > 0) {
        try {
          await bookingRepository.insertClassSessions(classSessions);
        } catch (sessionError: any) {
          console.error("Failed to generate class sessions:", sessionError);
        }
      }
    }
  },

  // Get bookings for currently logged-in student with real course progress
  async getMyBookings(userId: string) {
    const student = await bookingRepository.findStudentProfileByUserId(userId);
    if (!student) {
      return [];
    }

    const [bookings, completedLessonIds] = await Promise.all([
      bookingRepository.findByStudentId(student.student_id),
      bookingRepository.findCompletedLessonIdsByStudentId(student.student_id)
    ]);
    const completedSet = new Set(completedLessonIds);

    return bookings.map((b: any) => ({
      ...b,
      ...computeEnrolledCourseProgress(b, completedSet)
    }));
  },

  // Get student wallet balance and transaction logs
  async getStudentWallet(userId: string) {
    // 1. Get or create wallet
    let wallet = await prisma.wallet.findUnique({
      where: { user_id: userId }
    });
    if (!wallet) {
      wallet = await prisma.wallet.create({
        data: { user_id: userId, balance: 0, currency: 'VND' }
      });
    }

    // 2. Fetch student transactions
    const transactions = await prisma.transaction.findMany({
      where: { user_id: userId },
      orderBy: { created_at: 'desc' }
    });

    const formattedTransactions = transactions.map((tx: any) => {
      const desc = tx.description || '';
      const isExpense = desc.toLowerCase().includes('thanh toán') || desc.toLowerCase().includes('khấu trừ') || desc.toLowerCase().includes('phí');
      return {
        transaction_id: tx.transaction_id,
        type: isExpense ? 'expense' : 'deposit',
        amount: Number(tx.amount),
        status: (tx.status === 'success' || tx.status === 'refunded') ? tx.status : tx.status === 'pending' ? 'pending' : 'failed',
        description: tx.description || 'Nạp tiền vào tài khoản',
        created_at: tx.created_at
      };
    });

    return {
      balance: Number(wallet.balance),
      transactions: formattedTransactions
    };
  },

  // Mock deposit for student wallet (BUG-005: kiểm tra tổng số dư sau nạp; BUG-008: chế độ ví giả lập đồ án)
  async depositStudentWallet(userId: string, amount: number) {
    const MAX_WALLET_BALANCE = 99_000_000;
    const existingWallet = await prisma.wallet.findUnique({ where: { user_id: userId } });
    const currentBalance = existingWallet ? Number(existingWallet.balance) : 0;
    if (currentBalance + amount > MAX_WALLET_BALANCE) {
      throw new Error(`Tổng số dư ví sau khi nạp không được vượt quá ${MAX_WALLET_BALANCE.toLocaleString('vi-VN')} VNĐ`);
    }

    // 1. Upsert wallet
    const wallet = await prisma.wallet.upsert({
      where: { user_id: userId },
      create: { user_id: userId, balance: amount, currency: 'VND' },
      update: { balance: { increment: amount }, updated_at: new Date() }
    });

    // 2. Create transaction record
    await prisma.transaction.create({
      data: {
        user_id: userId,
        amount: amount,
        payment_method: 'mock',
        description: 'Nạp tiền giả lập vào ví học viên',
        status: 'success',
        paid_at: new Date()
      }
    });

    return {
      balance: Number(wallet.balance),
      amount_deposited: amount
    };
  },

  // Pay booking using wallet
  async payBooking(userId: string, bookingId: string) {
    // 1. Fetch booking with course details
    const booking = await prisma.booking.findUnique({
      where: { booking_id: bookingId },
      include: {
        course: {
          include: {
            tutor: {
              include: {
                user: true
              }
            }
          }
        }
      }
    });

    if (!booking) {
      throw new Error('Không tìm thấy thông tin đăng ký khóa học');
    }

    // 2. Fetch student profile and authorize
    const student = await bookingRepository.findStudentProfileByUserId(userId);
    if (!student || booking.student_id !== student.student_id) {
      throw new Error('Bạn không có quyền thanh toán cho hóa đơn đăng ký này');
    }

    if (booking.payment_status === 'paid') {
      throw new Error('Đơn đăng ký này đã được thanh toán thành công.');
    }

    if (booking.status === 'cancelled') {
      throw new Error('Đơn đăng ký đã bị hủy, không thể tiến hành thanh toán.');
    }

    if (booking.status === 'refunded' || booking.payment_status === 'refunded') {
      throw new Error('Đơn đăng ký này đã được hoàn tiền, không thể thanh toán lại.');
    }

    if (booking.course?.tutor?.user?.status && booking.course.tutor.user.status !== 'active') {
      throw new Error('Tài khoản gia sư của khóa học này hiện đang bị khóa, tạm thời không thể thanh toán.');
    }

    if (booking.course.type === 'video') {
      const approvedLessonsCount = await prisma.courseLesson.count({
        where: {
          course_id: booking.course_id,
          approval_status: 'approved'
        }
      });
      if (booking.course.status !== 'published' || approvedLessonsCount === 0) {
        throw new Error('Khóa học Video hiện chưa mở bán hoặc chưa có bài giảng được Admin phê duyệt.');
      }
    }

    const totalAmount = Number(booking.total_amount);

    // 3. Check wallet balance
    const wallet = await prisma.wallet.findUnique({
      where: { user_id: userId }
    });

    if (!wallet || Number(wallet.balance) < totalAmount) {
      throw new Error('Số dư ví học viên không đủ. Vui lòng nạp thêm tiền.');
    }

    // 4. Calculate fees (from dynamic policy config)
    const policy = await getPolicySettings();
    const platformFee = computePercentAmount(totalAmount, policy.platformFeePercent);
    const tutorShare = totalAmount - platformFee;

    // 5. Execute transaction
    const updatedBooking = await prisma.$transaction(async (tx) => {
      // Deduct student wallet
      await tx.wallet.update({
        where: { user_id: userId },
        data: { balance: { decrement: totalAmount }, updated_at: new Date() }
      });

      // Credit tutor wallet
      const tutorUserId = booking.course.tutor.user_id;
      await tx.wallet.upsert({
        where: { user_id: tutorUserId },
        create: { user_id: tutorUserId, balance: tutorShare, currency: 'VND' },
        update: { balance: { increment: tutorShare }, updated_at: new Date() }
      });

      // Create student transaction log
      await tx.transaction.create({
        data: {
          user_id: userId,
          booking_id: bookingId,
          amount: totalAmount,
          payment_method: 'wallet',
          description: `Thanh toán học phí khóa học: ${booking.course.title}`,
          status: 'success',
          paid_at: new Date()
        }
      });

      // Create tutor transaction log
      await tx.transaction.create({
        data: {
          user_id: tutorUserId,
          booking_id: bookingId,
          amount: tutorShare,
          payment_method: 'wallet',
          description: `Nhận học phí khóa học: ${booking.course.title} (đã khấu trừ 10% phí nền tảng)`,
          status: 'success',
          paid_at: new Date()
        }
      });

      // Update booking status to paid & confirmed
      return await tx.booking.update({
        where: { booking_id: bookingId },
        data: {
          payment_status: 'paid',
          status: 'confirmed',
          platform_fee: platformFee,
          updated_at: new Date()
        }
      });
    });

    // 6. Generate class sessions if it is an online class
    if (booking.course.type === 'online') {
      try {
        await this.generateClassSessionsForBooking(bookingId);
      } catch (sessionErr) {
        console.error('Error generating class sessions after payment:', sessionErr);
      }
    }

    return updatedBooking;
  }
};
