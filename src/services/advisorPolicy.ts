import { env } from '../config/env';
import type { AdvisorIndexChunk } from '../types/advisor.types';
import { hashContent } from '../utils/advisorText';

/**
 * Kho chính sách & quy trình cho Chatbox AI tư vấn [BE-ADV-03].
 * Mỗi chính sách là 1 chunk riêng để RAG tìm được theo câu hỏi ("hủy lớp thì mất bao nhiêu?").
 * Con số lấy từ code nghiệp vụ thật: booking.service.ts, classRequest.controller.ts, refundTicket.controller.ts.
 */

export const ADVISOR_POLICY_IDS = [
  'buy_online_video',
  'wallet',
  'offline_flow',
  'escrow_48h',
  'refund_7_days',
  'role_restrictions',
  'free_course'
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

/** Dựng lại mỗi lần gọi để số giờ ký quỹ luôn theo cấu hình hiện tại (ESCROW_PAYMENT_DEADLINE_HOURS). */
export function getAdvisorPolicyEntries(): AdvisorPolicyEntry[] {
  const escrowHours = env.escrowPaymentDeadlineHours;

  return [
    {
      id: 'buy_online_video',
      title: 'Cách mua khóa học Online và Video',
      content:
        'Cách mua khóa học Online (học trực tuyến có giáo viên) và khóa Video (tự học): ' +
        'học viên đăng nhập bằng tài khoản học viên, mở trang khóa học và bấm đăng ký. ' +
        'Hệ thống tạo đơn đăng ký chờ thanh toán, sau đó thanh toán bằng số dư ví trên hệ thống. ' +
        `Khi thanh toán, ${TUTOR_SHARE_PERCENT}% học phí chuyển cho gia sư và nền tảng thu ${PLATFORM_FEE_PERCENT}% phí dịch vụ. ` +
        'Mỗi khóa học chỉ đăng ký được một lần. Khóa Online sau khi thanh toán sẽ có lịch học các buổi, khóa Video xem được bài giảng ngay. ' +
        'Hiện chưa có chức năng hoàn tiền sau khi đã thanh toán khóa Online hoặc Video.'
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
        `nộp đủ thì lớp bắt đầu, và có ${REFUND_WINDOW_DAYS} ngày đầu để gửi yêu cầu hủy lớp hoặc hoàn tiền nếu cần. ` +
        'Học phí tham khảo theo khối lớp và số buổi mỗi tuần có ở bảng giá tham khảo.'
    },
    {
      id: 'escrow_48h',
      title: 'Ký quỹ giữ chỗ khi học Offline',
      content:
        `Sau khi Admin giao lớp Offline, học viên và gia sư có ${escrowHours} giờ để nộp tiền giữ chỗ (ký quỹ). ` +
        'Học viên nộp 100% học phí tháng đầu; gia sư nộp phí nhận lớp bằng ' +
        `${PLACEMENT_FEE_PERCENT}% học phí tháng đầu. Cả hai khoản được trừ từ ví. ` +
        `Quá ${escrowHours} giờ mà học viên chưa nộp: lớp chuyển sang hết hạn (đóng hẳn) và gia sư được hoàn 100% phí nhận lớp đã nộp. ` +
        `Quá ${escrowHours} giờ mà gia sư chưa nộp: lớp quay lại trạng thái mở để tìm gia sư khác và học viên được hoàn 100% học phí đã nộp.`
    },
    {
      id: 'refund_7_days',
      title: 'Hủy lớp và hoàn tiền Offline trong 7 ngày',
      content:
        `Với lớp Offline, học viên hoặc gia sư được gửi yêu cầu hủy lớp và hoàn tiền trong ${REFUND_WINDOW_DAYS} ngày kể từ ngày giao lớp; ` +
        `quá ${REFUND_WINDOW_DAYS} ngày thì không gửi được nữa. Admin xem xét và xác định bên có lỗi. ` +
        `Nếu lỗi thuộc học viên: học viên bị phạt ${STUDENT_FAULT_PENALTY_PERCENT}% học phí (được hoàn ${100 - STUDENT_FAULT_PENALTY_PERCENT}%), gia sư được hoàn 100% phí nhận lớp. ` +
        `Nếu lỗi thuộc gia sư: gia sư bị phạt ${TUTOR_FAULT_PENALTY_PERCENT}% phí nhận lớp (được hoàn ${100 - TUTOR_FAULT_PENALTY_PERCENT}%), học viên được hoàn 100% học phí. ` +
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
    }
  ];
}

/** Chuyển kho chính sách thành các chunk để embed (mỗi chính sách 1 chunk, entity_key = id chính sách). */
export function buildPolicyDocs(): AdvisorIndexChunk[] {
  return getAdvisorPolicyEntries().map((entry) => {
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
