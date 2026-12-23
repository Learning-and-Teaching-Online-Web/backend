"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_POLICY_FAQ_TEMPLATES = exports.DEFAULT_POLICY_SECTION_TEMPLATES = exports.POLICY_PLACEHOLDER_TOKENS = void 0;
exports.cloneDefaultSectionTemplates = cloneDefaultSectionTemplates;
exports.cloneDefaultFaqTemplates = cloneDefaultFaqTemplates;
exports.resolvePolicyPlaceholders = resolvePolicyPlaceholders;
exports.POLICY_PLACEHOLDER_TOKENS = [
    '[PLATFORM_FEE_PERCENT]',
    '[TUTOR_SHARE_PERCENT]',
    '[COMMISSION_RATE_PERCENT]',
    '[STUDENT_COMMISSION_PERCENT]',
    '[STUDENT_DEPOSIT_RETURN_PERCENT]',
    '[ESCROW_DEADLINE_HOURS]',
    '[REFUND_WINDOW_DAYS]',
    '[STUDENT_FAULT_PENALTY_PERCENT]',
    '[STUDENT_REFUND_PERCENT]',
    '[TUTOR_FAULT_PENALTY_PERCENT]',
    '[TUTOR_REFUND_PERCENT]',
    '[ONLINE_LATE_GRACE_MINUTES]',
    '[ONLINE_VIDEO_REFUND_NOTE]',
];
exports.DEFAULT_POLICY_SECTION_TEMPLATES = [
    {
        id: 'buy_online_video',
        title: 'Cách mua khóa học Online và Video',
        content: 'Cách mua khóa học Online (học trực tuyến có giáo viên) và khóa Video (tự học): ' +
            'học viên đăng nhập bằng tài khoản học viên, mở trang khóa học và bấm đăng ký. ' +
            'Hệ thống tạo đơn đăng ký chờ thanh toán, sau đó thanh toán bằng số dư ví trên hệ thống. ' +
            'Khi thanh toán, [TUTOR_SHARE_PERCENT]% học phí chuyển cho gia sư và nền tảng thu [PLATFORM_FEE_PERCENT]% phí dịch vụ. ' +
            'Mỗi khóa học chỉ đăng ký được một lần. Khóa Online sau khi thanh toán sẽ có lịch học các buổi, khóa Video xem được bài giảng ngay. ' +
            '[ONLINE_VIDEO_REFUND_NOTE]',
    },
    {
        id: 'wallet',
        title: 'Ví trên hệ thống',
        content: 'Ví của học viên dùng để thanh toán khóa học. Học viên nạp tiền vào ví trong trang học viên (mục Ví), ' +
            'số dư phải đủ học phí thì mới thanh toán được; nếu thiếu, hãy nạp thêm phần còn thiếu rồi thanh toán lại. ' +
            'Học viên cũng dùng ví để nộp học phí tháng đầu khi học Offline với gia sư tại nhà.',
    },
    {
        id: 'offline_flow',
        title: 'Quy trình học Offline với gia sư tại nhà',
        content: 'Học Offline (gia sư dạy tại nhà) không mua trực tiếp như khóa Online hay Video mà theo quy trình: ' +
            'học viên gửi yêu cầu mở lớp (môn, khối lớp, số buổi mỗi tuần, địa chỉ, mức học phí mong muốn) tại trang Tìm gia sư; ' +
            'Admin kiểm duyệt rồi mở lớp công khai; các gia sư ứng tuyển (hoặc học viên chỉ định sẵn một gia sư); ' +
            'Admin chọn gia sư và giao lớp; hai bên có [ESCROW_DEADLINE_HOURS] giờ để nộp tiền giữ chỗ (ký quỹ); ' +
            'nộp đủ thì lớp bắt đầu, và có [REFUND_WINDOW_DAYS] ngày đầu để gửi yêu cầu hủy lớp hoặc hoàn tiền nếu cần. ' +
            'Hết [REFUND_WINDOW_DAYS] ngày mà không có khiếu nại, học viên được hoàn [STUDENT_DEPOSIT_RETURN_PERCENT]% học phí tháng đầu về ví; ' +
            'từ đó học viên trả học phí trực tiếp cho gia sư. ' +
            'Học phí tham khảo theo khối lớp và số buổi mỗi tuần có ở bảng giá tham khảo.',
    },
    {
        id: 'escrow_48h',
        title: 'Ký quỹ giữ chỗ khi học Offline',
        content: 'Sau khi Admin giao lớp Offline, học viên và gia sư có [ESCROW_DEADLINE_HOURS] giờ để nộp tiền giữ chỗ (ký quỹ). ' +
            'Học viên nộp 100% học phí tháng đầu làm tiền đặt cọc; gia sư nộp phí nhận lớp bằng ' +
            '[COMMISSION_RATE_PERCENT]% học phí tháng đầu. Cả hai khoản được trừ từ ví. ' +
            'Nền tảng thu hoa hồng một lần: [STUDENT_COMMISSION_PERCENT]% học phí tháng đầu từ học viên và phí nhận lớp từ gia sư; ' +
            'hết [REFUND_WINDOW_DAYS] ngày bảo hộ mà không có khiếu nại, học viên được hoàn [STUDENT_DEPOSIT_RETURN_PERCENT]% tiền đặt cọc. ' +
            'Quá [ESCROW_DEADLINE_HOURS] giờ mà học viên chưa nộp: lớp chuyển sang hết hạn (đóng hẳn) và gia sư được hoàn 100% phí nhận lớp đã nộp. ' +
            'Quá [ESCROW_DEADLINE_HOURS] giờ mà gia sư chưa nộp: lớp quay lại trạng thái mở để tìm gia sư khác và học viên được hoàn 100% học phí đã nộp.',
    },
    {
        id: 'refund_7_days',
        title: 'Hủy lớp và hoàn tiền Offline trong [REFUND_WINDOW_DAYS] ngày',
        content: 'Với lớp Offline, học viên hoặc gia sư được gửi yêu cầu hủy lớp và hoàn tiền trong [REFUND_WINDOW_DAYS] ngày kể từ ngày giao lớp; ' +
            'quá [REFUND_WINDOW_DAYS] ngày thì không gửi được nữa. Admin xem xét và xác định bên có lỗi. ' +
            'Nếu lỗi thuộc học viên: học viên bị phạt [STUDENT_FAULT_PENALTY_PERCENT]% học phí (được hoàn [STUDENT_REFUND_PERCENT]%), gia sư được hoàn 100% phí nhận lớp. ' +
            'Nếu lỗi thuộc gia sư: gia sư bị phạt [TUTOR_FAULT_PENALTY_PERCENT]% phí nhận lớp (được hoàn [TUTOR_REFUND_PERCENT]%), học viên được hoàn 100% học phí. ' +
            'Nếu Admin từ chối yêu cầu thì lớp tiếp tục học bình thường. ' +
            'Hết [REFUND_WINDOW_DAYS] ngày mà không có khiếu nại đang chờ xử lý, học viên được hoàn [STUDENT_DEPOSIT_RETURN_PERCENT]% học phí tháng đầu, nền tảng giữ [STUDENT_COMMISSION_PERCENT]%. ' +
            'Khóa Online và Video không có hoàn tiền sau khi thanh toán.',
    },
    {
        id: 'role_restrictions',
        title: 'Ai được mua khóa học',
        content: 'Chỉ tài khoản học viên mới mua được khóa học và nộp học phí lớp Offline. ' +
            'Tài khoản gia sư và Admin chỉ xem và tư vấn, không mua được khóa học. ' +
            'Khách chưa đăng nhập có thể xem khóa học và hỏi tư vấn nhưng phải đăng nhập (hoặc đăng ký) bằng tài khoản học viên mới đăng ký và thanh toán được.',
    },
    {
        id: 'free_course',
        title: 'Khóa học miễn phí',
        content: 'Khóa học có học phí 0 đồng là khóa miễn phí, không cần nạp tiền vào ví để học. ' +
            'Học viên vẫn cần đăng nhập bằng tài khoản học viên và đăng ký khóa học như khóa thường. ' +
            'Khóa miễn phí phù hợp để học thử trước khi chọn khóa trả phí.',
    },
    {
        id: 'video_moderation',
        title: 'Kiểm duyệt bài giảng Video và bảo vệ video_url',
        content: 'Mọi bài giảng trong khóa Video đều phải qua bước kiểm duyệt của Admin (trạng thái duyệt bài giảng) trước khi mở bán. ' +
            'Khóa học Video chỉ cho phép học viên mua khi khóa đã xuất bản (published) và có ít nhất 1 bài giảng được Admin phê duyệt. ' +
            'Đường dẫn video bài giảng (video_url) chỉ hiển thị cho học viên đã thanh toán mua khóa học (trừ gia sư sở hữu khóa và Admin), người chưa mua sẽ không xem được.',
    },
    {
        id: 'attendance',
        title: 'Quy định điểm danh lớp học Online',
        content: 'Hệ thống tự động ghi nhận điểm danh khi học viên tham gia phòng học trực tuyến của buổi học. ' +
            'Học viên vào phòng đúng giờ hoặc trong vòng [ONLINE_LATE_GRACE_MINUTES] phút kể từ giờ bắt đầu buổi học được tính có mặt (present); ' +
            'vào muộn quá [ONLINE_LATE_GRACE_MINUTES] phút bị tính đi trễ (late). ' +
            'Các trạng thái điểm danh gồm: có mặt (present), đi trễ (late), vắng (absent) và có phép (excused). Gia sư và Admin có thể xem hoặc điều chỉnh trạng thái điểm danh khi cần.',
    },
    {
        id: 'ai_privacy',
        title: 'Bảo mật và nguyên tắc hoạt động của Chatbox AI Gemini',
        content: 'Trợ lý tư vấn sử dụng mô hình Google Gemini và chỉ trả lời dựa trên dữ liệu khóa học, gia sư và quy định thật trên hệ thống. ' +
            'Mọi câu trả lời đều qua bộ kiểm tra chống bịa thông tin (grounding guard) để không tự bịa học phí, đường dẫn hay mã khóa học. ' +
            'Chatbox AI không yêu cầu và không xử lý mật khẩu, mã OTP hay thông tin thẻ ngân hàng; học viên không nên nhập thông tin nhạy cảm vào khung chat.',
    },
    {
        id: 'copyright_payout',
        title: 'Bản quyền bài giảng và thanh toán cho gia sư (Payout)',
        content: 'Nội dung bài giảng, tài liệu và video do gia sư tải lên thuộc bản quyền của gia sư và nền tảng; nghiêm cấm sao chép, tải lậu hoặc phát tán lại khi chưa được phép. ' +
            'Khi học viên thanh toán khóa Online/Video, [TUTOR_SHARE_PERCENT]% học phí được cộng tự động vào ví của gia sư (nền tảng thu [PLATFORM_FEE_PERCENT]%). ' +
            'Gia sư có thể tạo yêu cầu rút tiền từ số dư ví khả dụng để Admin kiểm tra và duyệt chi trả (payout).',
    },
];
exports.DEFAULT_POLICY_FAQ_TEMPLATES = [
    {
        id: 'faq-1',
        question: 'Nền tảng thu phí bao nhiêu cho khóa học Online và Video?',
        answer: 'Khi học viên thanh toán khóa Online hoặc Video, gia sư nhận [TUTOR_SHARE_PERCENT]% học phí vào ví và nền tảng thu [PLATFORM_FEE_PERCENT]% phí dịch vụ.',
    },
    {
        id: 'faq-2',
        question: 'Phí nhận lớp Offline của gia sư là bao nhiêu?',
        answer: 'Gia sư nộp phí nhận lớp bằng [COMMISSION_RATE_PERCENT]% học phí tháng đầu khi tham gia ký quỹ (escrow) cho lớp Offline.',
    },
    {
        id: 'faq-3',
        question: 'Thời hạn nộp tiền giữ chỗ (ký quỹ) lớp Offline là bao lâu?',
        answer: 'Sau khi Admin giao lớp, học viên và gia sư có [ESCROW_DEADLINE_HOURS] giờ để hoàn tất nộp tiền giữ chỗ qua ví.',
    },
    {
        id: 'faq-4',
        question: 'Học viên hoặc gia sư được yêu cầu hủy lớp/hoàn tiền Offline trong bao lâu?',
        answer: 'Trong vòng [REFUND_WINDOW_DAYS] ngày kể từ khi lớp được giao, hai bên có thể gửi yêu cầu hủy lớp và hoàn tiền. Lỗi thuộc học viên bị phạt [STUDENT_FAULT_PENALTY_PERCENT]% học phí; lỗi thuộc gia sư bị phạt [TUTOR_FAULT_PENALTY_PERCENT]% phí nhận lớp. Hết hạn mà không có khiếu nại, học viên được hoàn [STUDENT_DEPOSIT_RETURN_PERCENT]% học phí tháng đầu.',
    },
    {
        id: 'faq-5',
        question: 'Vào lớp Online trễ bao nhiêu phút thì bị tính đi trễ (late)?',
        answer: 'Học viên vào phòng học trong vòng [ONLINE_LATE_GRACE_MINUTES] phút đầu tính là có mặt (present); quá [ONLINE_LATE_GRACE_MINUTES] phút sẽ tính đi trễ (late).',
    },
    {
        id: 'faq-6',
        question: 'Khóa học Video khi nào mới được mở bán?',
        answer: 'Khóa Video cần ở trạng thái đã xuất bản (published) và có ít nhất 1 bài giảng video được Admin phê duyệt. Đường dẫn video_url chỉ hiển thị cho học viên đã thanh toán.',
    },
    {
        id: 'faq-7',
        question: 'Chatbox AI Gemini có đảm bảo an toàn thông tin không?',
        answer: 'Chatbox AI chỉ trả lời dựa trên dữ liệu thật của hệ thống qua bộ kiểm tra grounding guard và không yêu cầu hay xử lý mật khẩu, OTP hoặc thông tin thẻ ngân hàng.',
    },
];
function cloneDefaultSectionTemplates() {
    return exports.DEFAULT_POLICY_SECTION_TEMPLATES.map((item) => ({ ...item }));
}
function cloneDefaultFaqTemplates() {
    return exports.DEFAULT_POLICY_FAQ_TEMPLATES.map((item) => ({ ...item }));
}
function resolvePolicyPlaceholders(text, policy) {
    const tutorShare = 100 - policy.platformFeePercent;
    const studentRefund = 100 - policy.studentFaultPenaltyPercent;
    const tutorRefund = 100 - policy.tutorFaultPenaltyPercent;
    const onlineRefundNote = policy.allowOnlineVideoRefund
        ? 'Khóa Online và Video được hỗ trợ xem xét hoàn tiền theo quy định hiện hành trên hệ thống.'
        : 'Hiện chưa có chức năng hoàn tiền sau khi đã thanh toán khóa Online hoặc Video.';
    const replacements = {
        '[PLATFORM_FEE_PERCENT]': String(policy.platformFeePercent),
        '[TUTOR_SHARE_PERCENT]': String(tutorShare),
        '[COMMISSION_RATE_PERCENT]': String(policy.commissionRatePercent),
        '[STUDENT_COMMISSION_PERCENT]': String(policy.studentCommissionPercent),
        '[STUDENT_DEPOSIT_RETURN_PERCENT]': String(100 - policy.studentCommissionPercent),
        '[ESCROW_DEADLINE_HOURS]': String(policy.escrowPaymentDeadlineHours),
        '[REFUND_WINDOW_DAYS]': String(policy.refundWindowDays),
        '[STUDENT_FAULT_PENALTY_PERCENT]': String(policy.studentFaultPenaltyPercent),
        '[STUDENT_REFUND_PERCENT]': String(studentRefund),
        '[TUTOR_FAULT_PENALTY_PERCENT]': String(policy.tutorFaultPenaltyPercent),
        '[TUTOR_REFUND_PERCENT]': String(tutorRefund),
        '[ONLINE_LATE_GRACE_MINUTES]': String(policy.attendanceLateGraceMinutes),
        '[ONLINE_VIDEO_REFUND_NOTE]': onlineRefundNote,
    };
    return Object.entries(replacements).reduce((acc, [token, value]) => acc.split(token).join(value), text);
}
