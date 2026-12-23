import { Prisma } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import { bookingRepository } from '../repositories/booking.repository';
import { bookingService, COURSE_FULL_MESSAGE, isCourseFull, isCourseFullLocked } from './booking.service';
import { computePercentAmount, getPolicySettings } from './systemConfig.service';
import {
  buildCreateOrderMac,
  buildQueryOrderMac,
  generateAppTransId,
  verifyCallbackMac,
} from '../utils/zalopay.util';
import type {
  CreatePaymentOrderResult,
  CreateZaloPayOrderInput,
  PaymentGatewayConfig,
  TransactionMetadataSnapshot,
  VerifyPaymentResult,
  ZaloPayCallbackData,
  ZaloPayCallbackRequestBody,
  ZaloPayCallbackResponse,
  ZaloPayCreateOrderApiResponse,
  ZaloPayEmbedDataPayload,
  ZaloPayItemPayload,
  ZaloPayOrderPurpose,
  ZaloPayQueryOrderApiResponse,
} from '../types/payment.types';

export const MIN_ZALOPAY_AMOUNT = 1_000;
export const MAX_ZALOPAY_AMOUNT = 100_000_000;

export class PaymentError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode = 400) {
    super(message);
    this.name = 'PaymentError';
    this.statusCode = statusCode;
  }
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function parseTransactionMetadata(raw: Prisma.JsonValue | null): TransactionMetadataSnapshot {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const purpose: ZaloPayOrderPurpose =
      obj.purpose === 'course_booking' ? 'course_booking' : 'wallet_deposit';
    return {
      purpose,
      userRole: typeof obj.userRole === 'string' ? obj.userRole : undefined,
      bookingId: typeof obj.bookingId === 'string' ? obj.bookingId : null,
      courseId: typeof obj.courseId === 'string' ? obj.courseId : null,
      courseTitle: typeof obj.courseTitle === 'string' ? obj.courseTitle : null,
      autoRefundedToWallet:
        typeof obj.autoRefundedToWallet === 'boolean' ? obj.autoRefundedToWallet : undefined,
    };
  }
  return { purpose: 'wallet_deposit' };
}

async function postZaloPayForm<TResponse>(
  url: string,
  params: Record<string, string | number | undefined>
): Promise<TResponse> {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') {
      form.append(key, String(value));
    } else if (key === 'bank_code') {
      form.append(key, '');
    }
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
    });
  } catch (networkErr: unknown) {
    const reason = networkErr instanceof Error ? networkErr.message : 'Lỗi kết nối mạng';
    throw new PaymentError(`Không thể kết nối tới cổng ZaloPay: ${reason}`, 502);
  }

  if (!response.ok) {
    throw new PaymentError(`Cổng ZaloPay phản hồi lỗi HTTP ${response.status}`, 502);
  }

  return (await response.json()) as TResponse;
}

interface FinalizeSuccessResult {
  alreadyProcessed: boolean;
  walletBalance: number | null;
  purpose: ZaloPayOrderPurpose;
  bookingId: string | null;
  courseId: string | null;
  shouldGenerateOnlineSessions: boolean;
  autoRefundedToWallet: boolean;
}

export const paymentService = {
  getPaymentConfig(): PaymentGatewayConfig {
    const zalopayEnabled = Boolean(env.zalopayAppId && env.zalopayKey1 && env.zalopayKey2);
    return {
      zalopayEnabled,
      mockDepositEnabled: env.enableMockDeposit,
      minAmount: MIN_ZALOPAY_AMOUNT,
      maxAmount: MAX_ZALOPAY_AMOUNT,
    };
  },

  async createZaloPayOrder(
    userId: string,
    userRole: string,
    input: CreateZaloPayOrderInput
  ): Promise<CreatePaymentOrderResult> {
    if (!env.zalopayAppId || !env.zalopayKey1 || !env.zalopayKey2) {
      throw new PaymentError(
        'Cổng thanh toán ZaloPay chưa được cấu hình đầy đủ trên máy chủ.',
        503
      );
    }

    const purpose = input.purpose;
    if (purpose !== 'wallet_deposit' && purpose !== 'course_booking') {
      throw new PaymentError('Loại giao dịch thanh toán không hợp lệ.', 400);
    }

    let amount = 0;
    let bookingId: string | null = null;
    let courseId: string | null = null;
    let courseTitle: string | null = null;
    let description = '';
    let items: ZaloPayItemPayload[] = [];

    if (purpose === 'wallet_deposit') {
      if (userRole !== 'student' && userRole !== 'tutor') {
        throw new PaymentError(
          'Chỉ tài khoản Học viên hoặc Gia sư mới có thể nạp tiền vào ví.',
          403
        );
      }

      const numericAmount = Number(input.amount);
      if (!Number.isFinite(numericAmount) || !Number.isInteger(numericAmount)) {
        throw new PaymentError('Số tiền nạp phải là số nguyên hợp lệ (VNĐ).', 400);
      }
      if (numericAmount < MIN_ZALOPAY_AMOUNT) {
        throw new PaymentError(
          `Số tiền nạp tối thiểu qua ZaloPay là ${MIN_ZALOPAY_AMOUNT.toLocaleString('vi-VN')} VNĐ.`,
          400
        );
      }
      if (numericAmount > MAX_ZALOPAY_AMOUNT) {
        throw new PaymentError(
          `Số tiền nạp tối đa mỗi lần là ${MAX_ZALOPAY_AMOUNT.toLocaleString('vi-VN')} VNĐ.`,
          400
        );
      }

      amount = numericAmount;
      const roleLabel = userRole === 'tutor' ? 'gia sư' : 'học viên';
      description = `Nạp tiền vào ví ${roleLabel} qua ZaloPay`;
      items = [
        {
          itemid: `wallet_${userRole}`,
          itemname: `Nạp tiền ví ${roleLabel}`,
          itemprice: amount,
          itemquantity: 1,
        },
      ];
    } else {
      // purpose === 'course_booking'
      if (userRole !== 'student') {
        throw new PaymentError('Chỉ tài khoản Học viên mới có thể thanh toán khóa học.', 403);
      }

      const requestedBookingId = (input.bookingId || '').trim();
      if (!requestedBookingId) {
        throw new PaymentError('Thiếu mã đơn đăng ký khóa học (bookingId).', 400);
      }

      const booking = await prisma.booking.findUnique({
        where: { booking_id: requestedBookingId },
        include: {
          course: {
            select: {
              course_id: true,
              title: true,
              type: true,
              status: true,
              max_students: true,
              tutor: {
                select: {
                  user: {
                    select: {
                      status: true,
                    },
                  },
                },
              },
            },
          },
        },
      });

      if (!booking || !booking.course) {
        throw new PaymentError('Không tìm thấy đơn đăng ký khóa học.', 404);
      }

      const student = await bookingRepository.findStudentProfileByUserId(userId);
      if (!student || booking.student_id !== student.student_id) {
        throw new PaymentError('Bạn không có quyền thanh toán cho đơn đăng ký này.', 403);
      }

      if (booking.payment_status === 'paid') {
        throw new PaymentError('Đơn đăng ký này đã được thanh toán thành công.', 400);
      }

      if (booking.status === 'cancelled') {
        throw new PaymentError('Đơn đăng ký đã bị hủy, không thể tiến hành thanh toán.', 400);
      }

      if (booking.status === 'refunded' || booking.payment_status === 'refunded') {
        throw new PaymentError('Đơn đăng ký này đã được hoàn tiền, không thể thanh toán lại.', 400);
      }

      if (booking.course.tutor?.user?.status && booking.course.tutor.user.status !== 'active') {
        throw new PaymentError(
          'Tài khoản gia sư của khóa học này hiện đang bị khóa, tạm thời không thể thanh toán.',
          400
        );
      }

      if (booking.course.type === 'video') {
        const approvedLessonsCount = await prisma.courseLesson.count({
          where: {
            course_id: booking.course_id,
            approval_status: 'approved',
          },
        });
        if (booking.course.status !== 'published' || approvedLessonsCount === 0) {
          throw new PaymentError(
            'Khóa học Video hiện chưa mở bán hoặc chưa có bài giảng được Admin phê duyệt.',
            400
          );
        }
      }

      if (await isCourseFull(booking.course)) {
        throw new PaymentError(COURSE_FULL_MESSAGE, 409);
      }

      amount = Math.round(Number(booking.total_amount));
      if (!Number.isFinite(amount) || amount < MIN_ZALOPAY_AMOUNT) {
        throw new PaymentError(
          `Số tiền khóa học (${amount.toLocaleString('vi-VN')} VNĐ) không hợp lệ để thanh toán qua ZaloPay (tối thiểu ${MIN_ZALOPAY_AMOUNT.toLocaleString('vi-VN')} VNĐ).`,
          400
        );
      }

      bookingId = booking.booking_id;
      courseId = booking.course.course_id;
      courseTitle = booking.course.title;
      description = `Thanh toán học phí khóa học qua ZaloPay: ${courseTitle}`;
      items = [
        {
          itemid: courseId,
          itemname: courseTitle,
          itemprice: amount,
          itemquantity: 1,
        },
      ];
    }

    const now = new Date();
    const appTransId = generateAppTransId(now);
    const appTime = now.getTime();
    const appUser = userId.replace(/-/g, '').slice(0, 32);

    const initialMetadata: TransactionMetadataSnapshot = {
      purpose,
      userRole,
      bookingId,
      courseId,
      courseTitle,
    };

    const pendingTx = await prisma.transaction.create({
      data: {
        user_id: userId,
        booking_id: bookingId,
        amount,
        payment_method: 'zalopay',
        category: purpose === 'course_booking' ? 'course_payment' : 'wallet_deposit',
        direction: purpose === 'course_booking' ? 'debit' : 'credit',
        description,
        status: 'pending',
        zalopay_order_id: appTransId,
        zalopay_callback_data: toPrismaJson(initialMetadata),
      },
    });

    const embedDataObj: ZaloPayEmbedDataPayload = {
      redirecturl: env.zalopayRedirectUrl,
      purpose,
      userId,
      transactionId: pendingTx.transaction_id,
      ...(bookingId ? { bookingId } : {}),
      ...(courseId ? { courseId } : {}),
      userRole,
    };

    const embedDataStr = JSON.stringify(embedDataObj);
    const itemStr = JSON.stringify(items);

    const mac = buildCreateOrderMac(
      {
        app_id: env.zalopayAppId,
        app_trans_id: appTransId,
        app_user: appUser,
        amount,
        app_time: appTime,
        embed_data: embedDataStr,
        item: itemStr,
      },
      env.zalopayKey1
    );

    const createPayload: Record<string, string | number | undefined> = {
      app_id: env.zalopayAppId,
      app_user: appUser,
      app_time: appTime,
      amount,
      app_trans_id: appTransId,
      embed_data: embedDataStr,
      item: itemStr,
      description,
      bank_code: '',
      mac,
    };

    if (env.zalopayCallbackUrl) {
      createPayload.callback_url = env.zalopayCallbackUrl;
    }

    let zpResponse: ZaloPayCreateOrderApiResponse;
    try {
      zpResponse = await postZaloPayForm<ZaloPayCreateOrderApiResponse>(
        `${env.zalopayEndpoint}/create`,
        createPayload
      );
    } catch (err: unknown) {
      await prisma.transaction.update({
        where: { transaction_id: pendingTx.transaction_id },
        data: { status: 'failed', updated_at: new Date() },
      });
      throw err;
    }

    if (zpResponse.return_code !== 1 || !zpResponse.order_url) {
      const failedMetadata: TransactionMetadataSnapshot = {
        ...initialMetadata,
        createResponse: zpResponse,
      };
      await prisma.transaction.update({
        where: { transaction_id: pendingTx.transaction_id },
        data: {
          status: 'failed',
          zalopay_callback_data: toPrismaJson(failedMetadata),
          updated_at: new Date(),
        },
      });
      throw new PaymentError(
        `ZaloPay từ chối tạo đơn thanh toán: ${zpResponse.sub_return_message || zpResponse.return_message || 'Lỗi không xác định'}`,
        502
      );
    }

    return {
      transactionId: pendingTx.transaction_id,
      appTransId,
      orderUrl: zpResponse.order_url,
      zpTransToken: zpResponse.zp_trans_token || null,
      qrCode: zpResponse.qr_code || null,
      amount,
      purpose,
      bookingId,
      courseId,
    };
  },

  async finalizeZaloPaySuccess(params: {
    transactionId: string;
    zpTransId: string | null;
    gatewayPayload: ZaloPayCallbackData | ZaloPayQueryOrderApiResponse;
    source: 'callback' | 'query';
  }): Promise<FinalizeSuccessResult> {
    const existingTx = await prisma.transaction.findUnique({
      where: { transaction_id: params.transactionId },
      include: {
        booking: {
          include: {
            course: {
              include: {
                tutor: {
                  select: { user_id: true },
                },
              },
            },
          },
        },
      },
    });

    if (!existingTx) {
      throw new PaymentError('Không tìm thấy giao dịch cần hoàn tất.', 404);
    }

    const meta = parseTransactionMetadata(existingTx.zalopay_callback_data);
    const purpose: ZaloPayOrderPurpose = existingTx.booking_id ? 'course_booking' : meta.purpose;
    const bookingId = existingTx.booking_id ?? meta.bookingId ?? null;
    const courseId = existingTx.booking?.course_id ?? meta.courseId ?? null;
    const amount = Number(existingTx.amount);

    const policy = purpose === 'course_booking' ? await getPolicySettings() : null;

    const txResult = await prisma.$transaction(async (tx) => {
      const mergedMetadata: TransactionMetadataSnapshot = {
        ...meta,
        purpose,
        bookingId,
        courseId,
        ...(params.source === 'callback'
          ? { callbackData: params.gatewayPayload as ZaloPayCallbackData }
          : { queryResponse: params.gatewayPayload as ZaloPayQueryOrderApiResponse }),
      };

      const claimed = await tx.transaction.updateMany({
        where: {
          transaction_id: existingTx.transaction_id,
          status: 'pending',
        },
        data: {
          status: 'success',
          zalopay_trans_id: params.zpTransId ?? existingTx.zalopay_trans_id,
          zalopay_callback_data: toPrismaJson(mergedMetadata),
          paid_at: new Date(),
          updated_at: new Date(),
        },
      });

      if (claimed.count === 0) {
        const wallet = await tx.wallet.findUnique({
          where: { user_id: existingTx.user_id },
        });
        return {
          alreadyProcessed: true,
          walletBalance: wallet ? Number(wallet.balance) : null,
          shouldGenerateOnlineSessions: false,
          autoRefundedToWallet: Boolean(meta.autoRefundedToWallet),
        };
      }

      // Trường hợp 1: Nạp tiền vào ví nội bộ (Học viên hoặc Gia sư)
      if (purpose === 'wallet_deposit' || !bookingId) {
        const wallet = await tx.wallet.upsert({
          where: { user_id: existingTx.user_id },
          create: {
            user_id: existingTx.user_id,
            balance: amount,
            currency: 'VND',
          },
          update: {
            balance: { increment: amount },
            updated_at: new Date(),
          },
        });

        return {
          alreadyProcessed: false,
          walletBalance: Number(wallet.balance),
          shouldGenerateOnlineSessions: false,
          autoRefundedToWallet: false,
        };
      }

      // Trường hợp 2: Thanh toán trực tiếp khóa học (Booking)
      const platformFeePercent = policy?.platformFeePercent ?? 10;
      const platformFee = computePercentAmount(amount, platformFeePercent);
      const tutorShare = amount - platformFee;

      // Kiểm tra lại sĩ số lúc tiền đã về (khóa dòng khóa học để các lượt thanh toán chạy lần lượt).
      // Khóa đã đủ chỗ ➜ hủy đơn này và tự động hoàn 100% vào ví học viên trả sau.
      const bookingCourse = existingTx.booking?.course;
      const courseFull = bookingCourse
        ? await isCourseFullLocked(tx, {
            course_id: bookingCourse.course_id,
            type: bookingCourse.type,
            max_students: bookingCourse.max_students,
          })
        : false;

      if (courseFull) {
        await tx.booking.updateMany({
          where: {
            booking_id: bookingId,
            payment_status: { notIn: ['paid', 'refunded'] },
            status: { notIn: ['cancelled', 'refunded'] },
          },
          data: {
            status: 'cancelled',
            cancelled_reason: 'Khóa học đã đủ số lượng học viên khi thanh toán hoàn tất, đã hoàn tiền vào ví',
            cancelled_at: new Date(),
            updated_at: new Date(),
          },
        });
      }

      const bookingClaim = courseFull ? { count: 0 } : await tx.booking.updateMany({
        where: {
          booking_id: bookingId,
          payment_status: { notIn: ['paid', 'refunded'] },
          status: { notIn: ['cancelled', 'refunded'] },
        },
        data: {
          payment_status: 'paid',
          status: 'confirmed',
          platform_fee: platformFee,
          updated_at: new Date(),
        },
      });

      if (bookingClaim.count === 0) {
        // Race condition: Booking đã được thanh toán (hoặc hủy) trước khi ZaloPay callback về -> tự động hoàn tiền vào ví học viên
        const refundedWallet = await tx.wallet.upsert({
          where: { user_id: existingTx.user_id },
          create: {
            user_id: existingTx.user_id,
            balance: amount,
            currency: 'VND',
          },
          update: {
            balance: { increment: amount },
            updated_at: new Date(),
          },
        });

        await tx.transaction.create({
          data: {
            user_id: existingTx.user_id,
            booking_id: bookingId,
            amount,
            payment_method: 'wallet',
            category: 'refund',
            direction: 'credit',
            description: courseFull
              ? `Hoàn tiền tự động vào ví do khóa học đã đủ số lượng học viên (${existingTx.zalopay_order_id || ''})`
              : `Hoàn tiền tự động vào ví do đơn khóa học đã được xử lý trước đó (${existingTx.zalopay_order_id || ''})`,
            status: 'refunded',
            paid_at: new Date(),
          },
        });

        await tx.transaction.update({
          where: { transaction_id: existingTx.transaction_id },
          data: {
            zalopay_callback_data: toPrismaJson({
              ...mergedMetadata,
              autoRefundedToWallet: true,
            }),
          },
        });

        return {
          alreadyProcessed: false,
          walletBalance: Number(refundedWallet.balance),
          shouldGenerateOnlineSessions: false,
          autoRefundedToWallet: true,
        };
      }

      // Cộng tiền chia sẻ (sau khi trừ phí nền tảng) vào ví Gia sư
      const tutorUserId = existingTx.booking?.course?.tutor?.user_id;
      const resolvedCourseTitle = existingTx.booking?.course?.title || meta.courseTitle || 'Khóa học';
      if (tutorUserId) {
        await tx.wallet.upsert({
          where: { user_id: tutorUserId },
          create: {
            user_id: tutorUserId,
            balance: tutorShare,
            currency: 'VND',
          },
          update: {
            balance: { increment: tutorShare },
            updated_at: new Date(),
          },
        });

        await tx.transaction.create({
          data: {
            user_id: tutorUserId,
            booking_id: bookingId,
            amount: tutorShare,
            payment_method: 'wallet',
            category: 'course_earning',
            direction: 'credit',
            description: `Nhận học phí khóa học: ${resolvedCourseTitle} (đã khấu trừ ${platformFeePercent}% phí nền tảng)`,
            status: 'success',
            paid_at: new Date(),
          },
        });
      }

      const studentWallet = await tx.wallet.findUnique({
        where: { user_id: existingTx.user_id },
      });

      return {
        alreadyProcessed: false,
        walletBalance: studentWallet ? Number(studentWallet.balance) : null,
        shouldGenerateOnlineSessions: existingTx.booking?.course?.type === 'online',
        autoRefundedToWallet: false,
      };
    });

    if (txResult.shouldGenerateOnlineSessions && bookingId) {
      try {
        await bookingService.generateClassSessionsForBooking(bookingId);
      } catch (sessionErr: unknown) {
        console.error('Error generating class sessions after ZaloPay payment:', sessionErr);
      }
    }

    return {
      ...txResult,
      purpose,
      bookingId,
      courseId,
    };
  },

  async handleZaloPayCallback(
    payload: ZaloPayCallbackRequestBody
  ): Promise<ZaloPayCallbackResponse> {
    const rawData = typeof payload.data === 'string' ? payload.data : '';
    const receivedMac = typeof payload.mac === 'string' ? payload.mac : '';

    if (!verifyCallbackMac(rawData, receivedMac, env.zalopayKey2)) {
      return {
        return_code: -1,
        return_message: 'mac not equal',
      };
    }

    let parsedData: ZaloPayCallbackData;
    try {
      parsedData = JSON.parse(rawData) as ZaloPayCallbackData;
    } catch {
      return {
        return_code: 0,
        return_message: 'invalid callback data JSON',
      };
    }

    const appTransId = parsedData.app_trans_id;
    if (!appTransId) {
      return {
        return_code: 0,
        return_message: 'missing app_trans_id',
      };
    }

    const existingTx = await prisma.transaction.findFirst({
      where: {
        zalopay_order_id: appTransId,
        payment_method: 'zalopay',
      },
      orderBy: { created_at: 'desc' },
    });

    if (!existingTx) {
      return {
        return_code: 0,
        return_message: 'transaction not found',
      };
    }

    await this.finalizeZaloPaySuccess({
      transactionId: existingTx.transaction_id,
      zpTransId: parsedData.zp_trans_id ? String(parsedData.zp_trans_id) : null,
      gatewayPayload: parsedData,
      source: 'callback',
    });

    return {
      return_code: 1,
      return_message: 'success',
    };
  },

  async verifyAndSyncZaloPayOrder(
    userId: string,
    appTransId: string
  ): Promise<VerifyPaymentResult> {
    const normalizedOrderId = appTransId.trim();
    if (!normalizedOrderId) {
      throw new PaymentError('Thiếu mã giao dịch ZaloPay (app_trans_id).', 400);
    }

    const existingTx = await prisma.transaction.findFirst({
      where: {
        zalopay_order_id: normalizedOrderId,
        payment_method: 'zalopay',
      },
      include: {
        booking: {
          select: { course_id: true },
        },
      },
      orderBy: { created_at: 'desc' },
    });

    if (!existingTx) {
      throw new PaymentError('Không tìm thấy giao dịch ZaloPay tương ứng.', 404);
    }

    if (existingTx.user_id !== userId) {
      throw new PaymentError('Bạn không có quyền truy vấn giao dịch này.', 403);
    }

    const meta = parseTransactionMetadata(existingTx.zalopay_callback_data);
    const purpose: ZaloPayOrderPurpose = existingTx.booking_id ? 'course_booking' : meta.purpose;
    const bookingId = existingTx.booking_id ?? meta.bookingId ?? null;
    const courseId = existingTx.booking?.course_id ?? meta.courseId ?? null;
    const amount = Number(existingTx.amount);

    // Nếu đã được xử lý trước đó (VD: callback đã về hoặc người dùng reload trang)
    if (existingTx.status === 'success') {
      const wallet = await prisma.wallet.findUnique({ where: { user_id: userId } });
      return {
        status: 'success',
        transactionId: existingTx.transaction_id,
        appTransId: normalizedOrderId,
        zpTransId: existingTx.zalopay_trans_id,
        amount,
        purpose,
        bookingId,
        courseId,
        walletBalance: wallet ? Number(wallet.balance) : null,
        message:
          purpose === 'wallet_deposit'
            ? 'Nạp tiền vào ví qua ZaloPay thành công!'
            : 'Thanh toán khóa học qua ZaloPay thành công!',
        alreadyProcessed: true,
      };
    }

    if (existingTx.status === 'failed') {
      return {
        status: 'failed',
        transactionId: existingTx.transaction_id,
        appTransId: normalizedOrderId,
        zpTransId: existingTx.zalopay_trans_id,
        amount,
        purpose,
        bookingId,
        courseId,
        walletBalance: null,
        message: 'Giao dịch ZaloPay không thành công hoặc đã bị hủy.',
        alreadyProcessed: true,
      };
    }

    if (!env.zalopayAppId || !env.zalopayKey1) {
      throw new PaymentError('Cổng ZaloPay chưa được cấu hình để truy vấn trạng thái.', 503);
    }

    const queryMac = buildQueryOrderMac(env.zalopayAppId, normalizedOrderId, env.zalopayKey1);
    const queryResponse = await postZaloPayForm<ZaloPayQueryOrderApiResponse>(
      `${env.zalopayEndpoint}/query`,
      {
        app_id: env.zalopayAppId,
        app_trans_id: normalizedOrderId,
        mac: queryMac,
      }
    );

    if (queryResponse.return_code === 1) {
      const zpTransId = queryResponse.zp_trans_id ? String(queryResponse.zp_trans_id) : null;
      const finalized = await this.finalizeZaloPaySuccess({
        transactionId: existingTx.transaction_id,
        zpTransId,
        gatewayPayload: queryResponse,
        source: 'query',
      });

      const successMessage = finalized.autoRefundedToWallet
        ? 'Không thể hoàn tất đơn khóa học (khóa học đã đủ số lượng học viên hoặc đơn đã được xử lý trước đó); số tiền thanh toán ZaloPay đã được hoàn tự động vào Ví nội bộ của bạn.'
        : purpose === 'wallet_deposit'
          ? `Nạp ${amount.toLocaleString('vi-VN')} VNĐ vào ví qua ZaloPay thành công!`
          : 'Thanh toán khóa học qua ZaloPay thành công! Bạn đã có thể bắt đầu học ngay.';

      return {
        status: 'success',
        transactionId: existingTx.transaction_id,
        appTransId: normalizedOrderId,
        zpTransId,
        amount,
        purpose: finalized.purpose,
        bookingId: finalized.bookingId,
        courseId: finalized.courseId,
        walletBalance: finalized.walletBalance,
        message: successMessage,
        alreadyProcessed: finalized.alreadyProcessed,
      };
    }

    if (queryResponse.return_code === 2) {
      const failedMeta: TransactionMetadataSnapshot = {
        ...meta,
        queryResponse,
      };
      await prisma.transaction.updateMany({
        where: {
          transaction_id: existingTx.transaction_id,
          status: 'pending',
        },
        data: {
          status: 'failed',
          zalopay_callback_data: toPrismaJson(failedMeta),
          updated_at: new Date(),
        },
      });

      return {
        status: 'failed',
        transactionId: existingTx.transaction_id,
        appTransId: normalizedOrderId,
        zpTransId: null,
        amount,
        purpose,
        bookingId,
        courseId,
        walletBalance: null,
        message:
          queryResponse.sub_return_message ||
          queryResponse.return_message ||
          'Giao dịch ZaloPay thất bại hoặc đã bị hủy.',
        alreadyProcessed: false,
      };
    }

    // return_code === 3 (Đang xử lý trên hệ thống ZaloPay)
    return {
      status: 'pending',
      transactionId: existingTx.transaction_id,
      appTransId: normalizedOrderId,
      zpTransId: null,
      amount,
      purpose,
      bookingId,
      courseId,
      walletBalance: null,
      message: 'Giao dịch đang được ZaloPay xử lý. Vui lòng đợi vài giây rồi kiểm tra lại.',
      alreadyProcessed: false,
    };
  },
};
