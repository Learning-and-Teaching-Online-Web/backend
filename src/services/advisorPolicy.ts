import type { AdvisorIndexChunk } from '../types/advisor.types';
import { hashContent } from '../utils/advisorText';
import { getCachedPolicySettings, type PolicySettings } from './systemConfig.service';

/**
 * Kho chính sách & quy trình cho Chatbox AI tư vấn [BE-ADV-03] & [BE-POL-01].
 * Mỗi chính sách là 1 chunk riêng để RAG tìm được theo câu hỏi ("hủy lớp thì mất bao nhiêu?").
 * Con số lấy động từ systemConfig.service.ts (fallback về mặc định khi chưa có trong system_configs).
 */

export const ADVISOR_POLICY_IDS = [
  'buy_online_video',
  'wallet',
  'offline_flow',
  'escrow_48h',
  'refund_7_days',
  'role_restrictions',
  'free_course',
  'video_moderation',
  'attendance',
  'ai_privacy',
  'copyright_payout'
] as const;
export type AdvisorPolicyId = (typeof ADVISOR_POLICY_IDS)[number];

/** Gia sư nhận 90% học phí khóa Online/Video, nền tảng thu 10% (booking.service.ts). */
export const PLATFORM_FEE_PERCENT = 10;
export const TUTOR_SHARE_PERCENT = 90;
/** Phí nhận lớp của gia sư học Offline: 35% học phí tháng đầu (classRequest.controller.ts). */
export const PLACEMENT_FEE_PERCENT = 35;
/** Số ngày được gửi yêu cầu hủy lớp/hoàn tiền kể từ ngày giao lớp (refundTicket.controller.ts). */
export const REFUND_WINDOW_DAYS = 7;
/** Phạt khi lỗi thuộc Học viên: 10% học phí. */
export const STUDENT_FAULT_PENALTY_PERCENT = 10;
/** Phạt khi lỗi thuộc Gia sư: 20% phí nhận lớp. */
export const TUTOR_FAULT_PENALTY_PERCENT = 20;

export interface AdvisorPolicyEntry {
  id: AdvisorPolicyId;
  title: string;
  content: string;
}

export interface PolicyFaq {
  question: string;
  answer: string;
}

/** Các tỉ lệ phần trăm hợp lệ theo chính sách hiện tại (dùng cho grounding guard). */
export function getPolicyPercents(policy: PolicySettings = getCachedPolicySettings()): number[] {
  return [
    policy.platformFeePercent,
    100 - policy.platformFeePercent,
    policy.commissionRatePercent,
    policy.studentFaultPenaltyPercent,
    policy.tutorFaultPenaltyPercent,
    100 - policy.studentFaultPenaltyPercent,
    100 - policy.tutorFaultPenaltyPercent,
    100
  ];
}

/** Dựng lại mỗi lần gọi để mọi con số chính sách luôn theo cấu hình hiện tại (system_configs). */
export function getAdvisorPolicyEntries(
  policy: PolicySettings = getCachedPolicySettings()
): AdvisorPolicyEntry[] {
  const platformFee = policy.platformFeePercent;
  const tutorShare = 100 - platformFee;
  const placementFee = policy.commissionRatePercent;
  const escrowHours = policy.escrowPaymentDeadlineHours;
  const refundDays = policy.refundWindowDays;
  const studentPenalty = policy.studentFaultPenaltyPercent;
  const tutorPenalty = policy.tutorFaultPenaltyPercent;
  const lateGraceMinutes = policy.attendanceLateGraceMinutes;
  const allowOnlineVideoRefund = Boolean(policy.allowOnlineVideoRefund);
  const onlineRefundSentence = allowOnlineVideoRefund
    ? 'Khóa Online và Video được hỗ trợ xem xét hoàn tiền theo quy định hiện hành trên hệ thống.'
    : 'Hiện chưa có chức năng hoàn tiền sau khi đã thanh toán khóa Online hoặc Video.';

  return [
    {
      id: 'buy_online_video',
      title: 'Cách mua khóa học Online và Video',
      content:
        'Cách mua khóa học Online (học trực tuyến có giáo viên) và khóa Video (tự học): ' +
        'học viên đăng nhập bằng tài khoản học viên, mở trang khóa học và bấm đăng ký. ' +
        'Hệ thống tạo đơn đăng ký chờ thanh toán, sau đó thanh toán bằng số dư ví trên hệ thống. ' +
        `Khi thanh toán, ${tutorShare}% học phí chuyển cho gia sư và nền tảng thu ${platformFee}% phí dịch vụ. ` +
        'Mỗi khóa học chỉ đăng ký được một lần. Khóa Online sau khi thanh toán sẽ có lịch học các buổi, khóa Video xem được bài giảng ngay. ' +
        onlineRefundSentence
    },
    {
      id: 'wallet',
      title: 'Ví trên hệ thống',
      content:
        'Ví của học viên dùng để thanh toán khóa học. Học viên nạp tiền vào ví trong trang học viên (mục Ví), ' +
        'số dư phải đủ học phí thì mới thanh toán được; nếu thiếu, hãy nạp thêm phần còn thiếu rồi thanh toán lại. ' +
        'Học viên cũng dùng ví để nộp học phí tháng đầu khi học Offline với gia sư tại nhà.'
    },
    {
      id: 'offline_flow',
      title: 'Quy trình học Offline với gia sư tại nhà',
      content:
        'Học Offline (gia sư dạy tại nhà) không mua trực tiếp như khóa Online hay Video mà theo quy trình: ' +
        'học viên gửi yêu cầu mở lớp (môn, khối lớp, số buổi mỗi tuần, địa chỉ, mức học phí mong muốn) tại trang Tìm gia sư; ' +
        'Admin kiểm duyệt rồi mở lớp công khai; các gia sư ứng tuyển (hoặc học viên chỉ định sẵn một gia sư); ' +
        `Admin chọn gia sư và giao lớp; hai bên có ${escrowHours} giờ để nộp tiền giữ chỗ (ký quỹ); ` +
        `nộp đủ thì lớp bắt đầu, và có ${refundDays} ngày đầu để gửi yêu cầu hủy lớp hoặc hoàn tiền nếu cần. ` +
        'Học phí tham khảo theo khối lớp và số buổi mỗi tuần có ở bảng giá tham khảo.'
    },
    {
      id: 'escrow_48h',
      title: 'Ký quỹ giữ chỗ khi học Offline',
      content:
        `Sau khi Admin giao lớp Offline, học viên và gia sư có ${escrowHours} giờ để nộp tiền giữ chỗ (ký quỹ). ` +
        'Học viên nộp 100% học phí tháng đầu; gia sư nộp phí nhận lớp bằng ' +
        `${placementFee}% học phí tháng đầu. Cả hai khoản được trừ từ ví. ` +
        `Quá ${escrowHours} giờ mà học viên chưa nộp: lớp chuyển sang hết hạn (đóng hẳn) và gia sư được hoàn 100% phí nhận lớp đã nộp. ` +
        `Quá ${escrowHours} giờ mà gia sư chưa nộp: lớp quay lại trạng thái mở để tìm gia sư khác và học viên được hoàn 100% học phí đã nộp.`
    },
    {
      id: 'refund_7_days',
      title: `Hủy lớp và hoàn tiền Offline trong ${refundDays} ngày`,
      content:
        `Với lớp Offline, học viên hoặc gia sư được gửi yêu cầu hủy lớp và hoàn tiền trong ${refundDays} ngày kể từ ngày giao lớp; ` +
        `quá ${refundDays} ngày thì không gửi được nữa. Admin xem xét và xác định bên có lỗi. ` +
        `Nếu lỗi thuộc học viên: học viên bị phạt ${studentPenalty}% học phí (được hoàn ${100 - studentPenalty}%), gia sư được hoàn 100% phí nhận lớp. ` +
        `Nếu lỗi thuộc gia sư: gia sư bị phạt ${tutorPenalty}% phí nhận lớp (được hoàn ${100 - tutorPenalty}%), học viên được hoàn 100% học phí. ` +
        'Nếu Admin từ chối yêu cầu thì lớp tiếp tục học bình thường. Khóa Online và Video không có hoàn tiền sau khi thanh toán.'
    },
    {
      id: 'role_restrictions',
      title: 'Ai được mua khóa học',
      content:
        'Chỉ tài khoản học viên mới mua được khóa học và nộp học phí lớp Offline. ' +
        'Tài khoản gia sư và Admin chỉ xem và tư vấn, không mua được khóa học. ' +
        'Khách chưa đăng nhập có thể xem khóa học và hỏi tư vấn nhưng phải đăng nhập (hoặc đăng ký) bằng tài khoản học viên mới đăng ký và thanh toán được.'
    },
    {
      id: 'free_course',
      title: 'Khóa học miễn phí',
      content:
        'Khóa học có học phí 0 đồng là khóa miễn phí, không cần nạp tiền vào ví để học. ' +
        'Học viên vẫn cần đăng nhập bằng tài khoản học viên và đăng ký khóa học như khóa thường. ' +
        'Khóa miễn phí phù hợp để học thử trước khi chọn khóa trả phí.'
    },
    {
      id: 'video_moderation',
      title: 'Kiểm duyệt bài giảng Video và bảo vệ video_url',
      content:
        'Mọi bài giảng trong khóa Video đều phải qua bước kiểm duyệt của Admin (trạng thái duyệt bài giảng) trước khi mở bán. ' +
        'Khóa học Video chỉ cho phép học viên mua khi khóa đã xuất bản (published) và có ít nhất 1 bài giảng được Admin phê duyệt. ' +
        'Đường dẫn video bài giảng (video_url) chỉ hiển thị cho học viên đã thanh toán mua khóa học (trừ gia sư sở hữu khóa và Admin), người chưa mua sẽ không xem được.'
    },
    {
      id: 'attendance',
      title: 'Quy định điểm danh lớp học Online',
      content:
        'Hệ thống tự động ghi nhận điểm danh khi học viên tham gia phòng học trực tuyến của buổi học. ' +
        `Học viên vào phòng đúng giờ hoặc trong vòng ${lateGraceMinutes} phút kể từ giờ bắt đầu buổi học được tính có mặt (present); ` +
        `vào muộn quá ${lateGraceMinutes} phút bị tính đi trễ (late). ` +
        'Các trạng thái điểm danh gồm: có mặt (present), đi trễ (late), vắng (absent) và có phép (excused). Gia sư và Admin có thể xem hoặc điều chỉnh trạng thái điểm danh khi cần.'
    },
    {
      id: 'ai_privacy',
      title: 'Bảo mật và nguyên tắc hoạt động của Chatbox AI Gemini',
      content:
        'Trợ lý tư vấn sử dụng mô hình Google Gemini và chỉ trả lời dựa trên dữ liệu khóa học, gia sư và quy định thật trên hệ thống. ' +
        'Mọi câu trả lời đều qua bộ kiểm tra chống bịa thông tin (grounding guard) để không tự bịa học phí, đường dẫn hay mã khóa học. ' +
        'Chatbox AI không yêu cầu và không xử lý mật khẩu, mã OTP hay thông tin thẻ ngân hàng; học viên không nên nhập thông tin nhạy cảm vào khung chat.'
    },
    {
      id: 'copyright_payout',
      title: 'Bản quyền bài giảng và thanh toán cho gia sư (Payout)',
      content:
        'Nội dung bài giảng, tài liệu và video do gia sư tải lên thuộc bản quyền của gia sư và nền tảng; nghiêm cấm sao chép, tải lậu hoặc phát tán lại khi chưa được phép. ' +
        `Khi học viên thanh toán khóa Online/Video, ${tutorShare}% học phí được cộng tự động vào ví của gia sư (nền tảng thu ${platformFee}%). ` +
        'Gia sư có thể tạo yêu cầu rút tiền từ số dư ví khả dụng để Admin kiểm tra và duyệt chi trả (payout).'
    }
  ];
}

/** Chuyển kho chính sách thành các chunk để embed (mỗi chính sách 1 chunk, entity_key = id chính sách). */
export function buildPolicyDocs(
  policy: PolicySettings = getCachedPolicySettings()
): AdvisorIndexChunk[] {
  return getAdvisorPolicyEntries(policy).map((entry) => {
    const content = `${entry.title}. ${entry.content}`;
    return {
      entity_type: 'policy',
      entity_key: entry.id,
      chunk_index: 0,
      content,
      content_hash: hashContent(content)
    };
  });
}

/** Danh sách câu hỏi thường gặp dùng cho trang chính sách công khai (số liệu đồng bộ với system_configs). */
export function getPolicyFaqs(
  policy: PolicySettings = getCachedPolicySettings()
): PolicyFaq[] {
  const tutorShare = 100 - policy.platformFeePercent;
  return [
    {
      question: 'Nền tảng thu phí bao nhiêu cho khóa học Online và Video?',
      answer: `Khi học viên thanh toán khóa Online hoặc Video, gia sư nhận ${tutorShare}% học phí vào ví và nền tảng thu ${policy.platformFeePercent}% phí dịch vụ.`
    },
    {
      question: 'Phí nhận lớp Offline của gia sư là bao nhiêu?',
      answer: `Gia sư nộp phí nhận lớp bằng ${policy.commissionRatePercent}% học phí tháng đầu khi tham gia ký quỹ (escrow) cho lớp Offline.`
    },
    {
      question: 'Thời hạn nộp tiền giữ chỗ (ký quỹ) lớp Offline là bao lâu?',
      answer: `Sau khi Admin giao lớp, học viên và gia sư có ${policy.escrowPaymentDeadlineHours} giờ để hoàn tất nộp tiền giữ chỗ qua ví.`
    },
    {
      question: 'Học viên hoặc gia sư được yêu cầu hủy lớp/hoàn tiền Offline trong bao lâu?',
      answer: `Trong vòng ${policy.refundWindowDays} ngày kể từ khi lớp được giao, hai bên có thể gửi yêu cầu hủy lớp và hoàn tiền. Lỗi thuộc học viên bị phạt ${policy.studentFaultPenaltyPercent}% học phí; lỗi thuộc gia sư bị phạt ${policy.tutorFaultPenaltyPercent}% phí nhận lớp.`
    },
    {
      question: 'Vào lớp Online trễ bao nhiêu phút thì bị tính đi trễ (late)?',
      answer: `Học viên vào phòng học trong vòng ${policy.attendanceLateGraceMinutes} phút đầu tính là có mặt (present); quá ${policy.attendanceLateGraceMinutes} phút sẽ tính đi trễ (late).`
    },
    {
      question: 'Khóa học Video khi nào mới được mở bán?',
      answer: 'Khóa Video cần ở trạng thái đã xuất bản (published) và có ít nhất 1 bài giảng video được Admin phê duyệt. Đường dẫn video_url chỉ hiển thị cho học viên đã thanh toán.'
    },
    {
      question: 'Chatbox AI Gemini có đảm bảo an toàn thông tin không?',
      answer: 'Chatbox AI chỉ trả lời dựa trên dữ liệu thật của hệ thống qua bộ kiểm tra grounding guard và không yêu cầu hay xử lý mật khẩu, OTP hoặc thông tin thẻ ngân hàng.'
    }
  ];
}
