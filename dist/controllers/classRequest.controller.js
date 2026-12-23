"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.classRequestController = void 0;
exports.mapToGradeLevel = mapToGradeLevel;
exports.formatGradeLevel = formatGradeLevel;
exports.determineFaultParty = determineFaultParty;
exports.resolveEscrowExpiration = resolveEscrowExpiration;
exports.refundEscrowPaymentOnce = refundEscrowPaymentOnce;
const prisma_1 = require("../config/prisma");
const client_1 = require("@prisma/client");
const systemConfig_service_1 = require("../services/systemConfig.service");
const studentCode_util_1 = require("../utils/studentCode.util");
const offlineClassReapply_util_1 = require("../utils/offlineClassReapply.util");
/** Lỗi nội bộ khi thanh toán ví cho lớp offline bị từ chối trong transaction. */
class WalletPaymentConflictError extends Error {
    reason;
    constructor(reason) {
        super(reason);
        this.reason = reason;
    }
}
function mapToGradeLevel(val) {
    if (!val)
        return null;
    const str = String(val).trim();
    if (Object.values(client_1.GradeLevel).includes(str))
        return str;
    const match = str.match(/(\d+)/);
    if (match) {
        const key = `grade_${match[1]}`;
        if (key in client_1.GradeLevel)
            return client_1.GradeLevel[key];
    }
    return null;
}
function formatGradeLevel(val) {
    if (!val)
        return 'Tất cả các lớp';
    const str = String(val).trim();
    const match = str.match(/^grade_(\d+)$/i);
    if (match) {
        return `Lớp ${match[1]}`;
    }
    return str;
}
async function buildSelectedTutorMap(items) {
    const codes = new Set();
    items.forEach((item) => {
        if (item && item.selected_tutor_code) {
            codes.add(String(item.selected_tutor_code).trim().toLowerCase());
        }
    });
    const tutorMap = new Map();
    if (codes.size === 0)
        return tutorMap;
    try {
        const tutors = await prisma_1.prisma.tutorProfile.findMany({
            where: {
                tutor_code: { in: Array.from(codes), mode: 'insensitive' },
            },
            select: {
                tutor_id: true,
                tutor_code: true,
                full_name: true,
                phone: true,
                avatar_url: true,
            },
        });
        tutors.forEach((t) => {
            if (t.tutor_code) {
                tutorMap.set(String(t.tutor_code).trim().toLowerCase(), {
                    tutor_id: t.tutor_id,
                    tutor_code: t.tutor_code,
                    full_name: t.full_name,
                    phone: t.phone,
                    avatar_url: t.avatar_url,
                });
            }
        });
    }
    catch (err) {
        console.error('Error building selected tutor map:', err);
    }
    return tutorMap;
}
function formatClassRequestResponse(cls, extraTutorMap) {
    if (!cls)
        return cls;
    const selCode = cls.selected_tutor_code ? String(cls.selected_tutor_code).trim() : null;
    let selectedTutor = cls.selected_tutor || null;
    if (!selectedTutor && selCode && extraTutorMap) {
        selectedTutor = extraTutorMap.get(selCode.toLowerCase()) || null;
    }
    return {
        ...cls,
        record_type: 'class_request',
        code: cls.class_code || cls.class_offline_code || cls.code || '',
        class_code: cls.class_code || cls.class_offline_code || cls.code || '',
        grade_level: formatGradeLevel(cls.grade_level),
        subject_name: cls.subject?.name || cls.subject_name || '',
        desired_price: cls.class_salary ? Number(cls.class_salary) : Number(cls.desired_price || 0),
        selected_tutor_code: selCode,
        selected_tutor: selectedTutor,
    };
}
/** Bỏ thông tin liên hệ riêng tư của học viên khỏi dữ liệu trả về cho API công khai. */
function hideClassRequestContact(cls) {
    if (!cls)
        return cls;
    const selectedTutor = cls.selected_tutor ? { ...cls.selected_tutor, phone: undefined } : cls.selected_tutor;
    return { ...cls, phone: undefined, email: undefined, student_id: undefined, selected_tutor: selectedTutor };
}
function formatOfflineClassResponse(cls, extraSubjectName) {
    if (!cls)
        return cls;
    const refundTickets = cls.refund_tickets || [];
    const hasPendingRefund = refundTickets.some((t) => t.status === 'PENDING');
    return {
        request_id: cls.class_id,
        class_id: cls.class_id,
        record_type: 'offline_class',
        code: cls.class_offline_code || '',
        class_code: cls.class_offline_code || '',
        student_name: cls.student_name,
        phone: cls.phone,
        email: cls.email || '',
        address_detail: cls.address_detail,
        district: cls.district || '',
        province: cls.province || '',
        grade_level: formatGradeLevel(cls.grade_level),
        subject_id: cls.subject_id || null,
        subject_name: extraSubjectName || cls.subject?.name || cls.subject_name || '',
        num_students: cls.num_students || 1,
        academic_level: cls.academic_level || '',
        sessions_per_week: cls.sessions_per_week || 2,
        study_time: cls.study_time || '',
        desired_price: Number(cls.class_salary || 0),
        commission_rate: Number(cls.commission_rate ?? (0, systemConfig_service_1.getCachedPolicySettings)().commissionRatePercent),
        status: cls.status,
        assigned_tutor: cls.tutor ? { full_name: cls.tutor.full_name, phone: cls.tutor.phone } : undefined,
        created_at: cls.created_at || cls.assigned_at,
        refund_deadline: cls.refund_deadline,
        refund_tickets: refundTickets,
        has_pending_refund: hasPendingRefund,
    };
}
// Helper: Kiểm tra nếu cả 2 khoản escrow (STUDENT_TUITION & TUTOR_PLACEMENT_FEE) đều đã PAID -> Tạo OfflineClass và XÓA ClassRequest
async function checkAndActivateOfflineClass(classRequestId) {
    const policy = await (0, systemConfig_service_1.getPolicySettings)();
    return await prisma_1.prisma.$transaction(async (tx) => {
        const payments = await tx.offlineClassPayment.findMany({
            where: { class_request_id: classRequestId },
        });
        const studentPayment = payments.find((p) => p.type === 'STUDENT_TUITION' && p.status === 'PAID');
        const tutorPayment = payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE' && p.status === 'PAID');
        if (!studentPayment || !tutorPayment) {
            return null; // Chưa đóng đủ cả 2 khoản
        }
        // Lấy tutor_id từ thông tin gia sư đã thanh toán hoặc application APPROVED (thực hiện trước khi xóa)
        const approvedApp = await tx.classApplication.findFirst({
            where: { class_request_id: classRequestId, status: 'APPROVED' },
            select: { tutor_id: true },
        });
        let tutor_id = approvedApp?.tutor_id;
        if (!tutor_id && tutorPayment.payer_user_id) {
            const tutorProfile = await tx.tutorProfile.findUnique({
                where: { user_id: tutorPayment.payer_user_id },
                select: { tutor_id: true },
            });
            tutor_id = tutorProfile?.tutor_id;
        }
        if (!tutor_id) {
            throw new Error('Không xác định được Gia sư nhận lớp để khởi tạo OfflineClass.');
        }
        // Chuyển tất cả đơn ứng tuyển còn PENDING sang REJECTED khi lớp được kích hoạt thành công
        await tx.classApplication.updateMany({
            where: {
                class_request_id: classRequestId,
                status: 'PENDING',
            },
            data: { status: 'REJECTED' },
        });
        // Atomic claim via delete-as-lock:
        let classRequest;
        try {
            classRequest = await tx.classRequest.delete({
                where: { request_id: classRequestId },
            });
        }
        catch (e) {
            if (e.code === 'P2025')
                return null; // lost the race — another concurrent call already activated this class
            throw e;
        }
        const now = new Date();
        const refundDeadline = (0, systemConfig_service_1.computeRefundDeadline)(now, policy); // snapshot assigned_at + refundWindowDays
        const offlineClass = await tx.offlineClass.create({
            data: {
                tutor_id,
                student_id: classRequest.student_id,
                class_offline_code: classRequest.class_code,
                student_name: classRequest.student_name,
                phone: classRequest.phone,
                email: classRequest.email,
                address_detail: classRequest.address_detail,
                district: classRequest.district,
                province: classRequest.province,
                grade_level: classRequest.grade_level,
                subject_id: classRequest.subject_id,
                num_students: classRequest.num_students,
                academic_level: classRequest.academic_level,
                sessions_per_week: classRequest.sessions_per_week,
                study_time: classRequest.study_time,
                class_salary: classRequest.class_salary,
                commission_rate: policy.commissionRatePercent,
                status: 'ACTIVE',
                assigned_at: now,
                refund_deadline: refundDeadline,
            },
        });
        // Gán class_id cho cả 2 dòng OfflineClassPayment
        await tx.offlineClassPayment.updateMany({
            where: { payment_id: { in: [studentPayment.payment_id, tutorPayment.payment_id] } },
            data: { class_id: offlineClass.class_id },
        });
        return offlineClass;
    });
}
async function determineFaultParty(studentPayment, tutorPayment) {
    return studentPayment?.status === 'PAID' ? 'TUTOR' : 'STUDENT';
}
async function resolveEscrowExpiration(classRequestId, faultPartyOverride) {
    const classRequest = await prisma_1.prisma.classRequest.findUnique({
        where: { request_id: classRequestId },
        include: {
            payments: {
                include: { transaction: true }
            }
        },
    });
    if (!classRequest)
        return null;
    if (classRequest.status !== 'WAITING_PAYMENT')
        return null;
    const payments = classRequest.payments || [];
    // Prioritize PAID payment record, then PENDING, then any matching type
    const studentPayment = payments.find((p) => p.type === 'STUDENT_TUITION' && p.status === 'PAID')
        || payments.find((p) => p.type === 'STUDENT_TUITION' && p.status === 'PENDING')
        || payments.find((p) => p.type === 'STUDENT_TUITION');
    const tutorPayment = payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE' && p.status === 'PAID')
        || payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE' && p.status === 'PENDING')
        || payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE');
    const faultParty = (faultPartyOverride === 'STUDENT' || faultPartyOverride === 'TUTOR')
        ? faultPartyOverride
        : await determineFaultParty(studentPayment, tutorPayment);
    // Khóa lớp trước: chỉ một lượt xử lý (job tự động, Admin, gia sư hủy nhận lớp) chuyển được lớp
    // ra khỏi WAITING_PAYMENT. Lượt chạy song song còn lại dừng ở đây, không hoàn tiền lần 2.
    const classClaim = await prisma_1.prisma.classRequest.updateMany({
        where: { request_id: classRequestId, status: 'WAITING_PAYMENT' },
        data: faultParty === 'STUDENT'
            ? { status: 'EXPIRED' }
            : { status: 'OPEN', selected_tutor_code: null, payment_deadline: null },
    });
    if (classClaim.count === 0)
        return null;
    if (faultParty === 'STUDENT') {
        if (studentPayment) {
            await expireEscrowPaymentIfUnchanged(studentPayment);
        }
        if (tutorPayment && tutorPayment.status === 'PAID') {
            const refundAmt = Number(tutorPayment.paid_amount || tutorPayment.required_amount || 0);
            let tutorUserId = tutorPayment.payer_user_id || tutorPayment.transaction?.user_id || null;
            if (!tutorUserId) {
                const approvedApp = await prisma_1.prisma.classApplication.findFirst({
                    where: { class_request_id: classRequestId, status: 'APPROVED' },
                    include: { tutor: { select: { user_id: true } } },
                });
                tutorUserId = approvedApp?.tutor?.user_id || null;
            }
            await refundEscrowPaymentOnce({
                paymentId: tutorPayment.payment_id,
                userId: tutorUserId,
                amount: refundAmt,
                description: `Hoàn tiền 100% phí nhận lớp escrow MS:${classRequest.class_code || classRequestId.slice(0, 8)} do Học viên trễ hạn nộp học phí`,
                logTag: 'resolveEscrowExpiration',
            });
        }
        else if (tutorPayment) {
            await expireEscrowPaymentIfUnchanged(tutorPayment);
        }
        await prisma_1.prisma.classApplication.updateMany({
            where: { class_request_id: classRequestId, status: { in: ['APPROVED', 'APPROVED_WAITING_FEE'] } },
            data: { status: 'EXPIRED' },
        });
        const updated = await prisma_1.prisma.classRequest.findUnique({
            where: { request_id: classRequestId },
        });
        return { updated, message: 'Đã xử lý trễ hạn phía Học viên. Lớp chuyển sang EXPIRED đóng vĩnh viễn.', faultParty };
    }
    else {
        if (tutorPayment) {
            await expireEscrowPaymentIfUnchanged(tutorPayment);
        }
        if (studentPayment && studentPayment.status === 'PAID') {
            const refundAmt = Number(studentPayment.paid_amount || studentPayment.required_amount || 0);
            let studentUserId = studentPayment.payer_user_id || studentPayment.transaction?.user_id || null;
            if (!studentUserId) {
                if (classRequest.student_id) {
                    const sp = await prisma_1.prisma.studentProfile.findUnique({
                        where: { student_id: classRequest.student_id },
                        select: { user_id: true },
                    });
                    studentUserId = sp?.user_id || null;
                }
                if (!studentUserId && classRequest.email) {
                    const u = await prisma_1.prisma.user.findFirst({
                        where: { email: { equals: classRequest.email, mode: 'insensitive' } },
                        select: { user_id: true },
                    });
                    studentUserId = u?.user_id || null;
                }
            }
            await refundEscrowPaymentOnce({
                paymentId: studentPayment.payment_id,
                userId: studentUserId,
                amount: refundAmt,
                description: `Hoàn tiền 100% học phí tháng đầu escrow MS:${classRequest.class_code || classRequestId.slice(0, 8)} do Gia sư từ chối/hủy nhận lớp`,
                logTag: 'resolveEscrowExpiration',
            });
        }
        await prisma_1.prisma.classApplication.updateMany({
            where: { class_request_id: classRequestId, status: { in: ['APPROVED', 'APPROVED_WAITING_FEE'] } },
            data: { status: faultPartyOverride === 'TUTOR' ? 'CANCELLED' : 'EXPIRED' },
        });
        const updated = await prisma_1.prisma.classRequest.findUnique({
            where: { request_id: classRequestId },
        });
        return { updated, message: 'Đã xử lý hủy/trễ hạn phía Gia sư. Lớp quay lại trạng thái OPEN và đã hoàn 100% tiền học phí về ví Học viên.', faultParty };
    }
}
/**
 * Hoàn tiền một khoản giữ chỗ đúng 1 lần: trong cùng transaction chỉ chuyển PAID -> REFUNDED khi khoản tiền
 * vẫn đang PAID, rồi mới cộng ví. Trả về false nếu khoản tiền đã được xử lý ở nơi khác (không cộng thêm).
 * Không xác định được người nhận: vẫn đánh dấu REFUNDED như trước (job quét bù sẽ hoàn sau).
 */
async function refundEscrowPaymentOnce(params) {
    const { paymentId, userId, amount, description, logTag } = params;
    const refunded = await prisma_1.prisma.$transaction(async (tx) => {
        const claim = await tx.offlineClassPayment.updateMany({
            where: { payment_id: paymentId, status: 'PAID' },
            data: { status: 'REFUNDED', refunded_amount: amount, refunded_at: new Date() },
        });
        if (claim.count === 0)
            return false;
        if (!userId)
            return true;
        await tx.wallet.upsert({
            where: { user_id: userId },
            update: { balance: { increment: amount }, updated_at: new Date() },
            create: { user_id: userId, balance: amount, currency: 'VND' },
        });
        await tx.transaction.create({
            data: {
                user_id: userId,
                amount,
                payment_method: 'wallet',
                category: 'refund',
                direction: 'credit',
                description,
                status: 'success',
                paid_at: new Date(),
            },
        });
        return true;
    });
    if (!refunded) {
        console.warn(`[${logTag}] Payment ${paymentId} đã được xử lý ở nơi khác, bỏ qua hoàn tiền.`);
    }
    else if (!userId) {
        console.error(`[${logTag}] Cannot resolve payer user for refunding payment ${paymentId}`);
    }
    return refunded;
}
/** Chuyển khoản tiền sang EXPIRED chỉ khi nó vẫn ở trạng thái đã đọc (không ghi đè khoản vừa được thanh toán/hoàn). */
async function expireEscrowPaymentIfUnchanged(payment) {
    await prisma_1.prisma.offlineClassPayment.updateMany({
        where: { payment_id: payment.payment_id, status: payment.status },
        data: { status: 'EXPIRED' },
    });
}
exports.classRequestController = {
    // 1. Học viên tạo yêu cầu tìm gia sư
    async create(req, res) {
        try {
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản Học viên để đăng bài tìm gia sư.' });
            }
            if (user.role === 'tutor') {
                return res.status(403).json({ message: 'Tài khoản Gia sư không thể tạo bài tìm gia sư. Vui lòng sử dụng tài khoản Học viên.' });
            }
            const { student_name, phone, email, address_detail, district, province, grade_level, grade_id: input_grade_id, subject_name, subject_id: input_subject_id, num_students, academic_level, sessions_per_week, study_time, tutor_requirement, selected_tutor_code, desired_price, class_salary, other_requirements, } = req.body;
            if (!student_name || !phone || !address_detail) {
                return res.status(400).json({
                    message: 'Vui lòng điền đầy đủ các thông tin bắt buộc (*)',
                });
            }
            const gEnum = mapToGradeLevel(grade_level || input_grade_id);
            let finalSubjectId = input_subject_id || null;
            if (!finalSubjectId && subject_name) {
                const foundSubject = await prisma_1.prisma.subject.findFirst({
                    where: { name: { equals: String(subject_name).trim(), mode: 'insensitive' } },
                });
                if (foundSubject) {
                    finalSubjectId = foundSubject.subject_id;
                }
            }
            const randomCode = `${Math.floor(80000 + Math.random() * 19999)}`;
            let student_id = undefined;
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            if (user && user.user_id && uuidRegex.test(String(user.user_id))) {
                let studentProfile = await prisma_1.prisma.studentProfile.findUnique({
                    where: { user_id: user.user_id },
                });
                if (!studentProfile) {
                    try {
                        studentProfile = await (0, studentCode_util_1.withUniqueStudentCodeRetry)((studentCode) => prisma_1.prisma.studentProfile.create({
                            data: {
                                user_id: user.user_id,
                                student_code: studentCode,
                                full_name: student_name || user.user_metadata?.full_name || '',
                                phone: phone || null,
                            },
                        }));
                    }
                    catch (_) {
                        // Ignore if profile auto-create fails
                    }
                }
                if (studentProfile) {
                    student_id = studentProfile.student_id;
                }
            }
            const priceInput = class_salary !== undefined ? class_salary : desired_price;
            const numericPrice = typeof priceInput === 'number'
                ? priceInput
                : Number(String(priceInput || 0).replace(/[^0-9.]/g, '')) || 0;
            const classRequest = await prisma_1.prisma.classRequest.create({
                data: {
                    class_code: randomCode,
                    student_id: student_id || null,
                    student_name,
                    phone,
                    email: email || null,
                    address_detail,
                    district: district || null,
                    province: province || null,
                    grade_level: gEnum,
                    subject_id: finalSubjectId,
                    num_students: num_students ? Number(num_students) : 1,
                    academic_level: academic_level || null,
                    sessions_per_week: sessions_per_week ? Number(sessions_per_week) : 2,
                    study_time: study_time || null,
                    tutor_requirement: tutor_requirement || null,
                    selected_tutor_code: selected_tutor_code || null,
                    class_salary: numericPrice,
                    other_requirements: other_requirements || null,
                    status: 'PENDING_ADMIN',
                },
                include: {
                    subject: { select: { name: true } },
                },
            });
            return res.status(201).json({
                message: 'Đăng ký tìm gia sư thành công! Yêu cầu đang chờ Admin kiểm duyệt nội dung.',
                data: formatClassRequestResponse(classRequest),
            });
        }
        catch (error) {
            console.error('Error creating class request:', error);
            return res.status(500).json({ message: 'Lỗi máy chủ khi tạo yêu cầu tìm gia sư.', error: error.message });
        }
    },
    // 2. Lấy danh sách Lớp học OPEN cho Gia sư & Công khai
    async getOpenClasses(req, res) {
        try {
            const { search, province, grade, page = 1, limit = 20 } = req.query;
            const where = { status: 'OPEN' };
            if (province && province !== '--Tất cả Tỉnh/Thành--' && province !== 'all') {
                where.province = { contains: String(province), mode: 'insensitive' };
            }
            if (grade && grade !== 'all') {
                const gEnum = mapToGradeLevel(grade);
                if (gEnum)
                    where.grade_level = gEnum;
            }
            if (search) {
                const searchStr = String(search).trim();
                const searchGradeEnum = mapToGradeLevel(searchStr);
                where.OR = [
                    { class_code: { contains: searchStr, mode: 'insensitive' } },
                    { address_detail: { contains: searchStr, mode: 'insensitive' } },
                    { district: { contains: searchStr, mode: 'insensitive' } },
                    { province: { contains: searchStr, mode: 'insensitive' } },
                    { student_name: { contains: searchStr, mode: 'insensitive' } },
                    { subject: { name: { contains: searchStr, mode: 'insensitive' } } },
                    ...(searchGradeEnum ? [{ grade_level: searchGradeEnum }] : []),
                ];
            }
            const take = Number(limit);
            const skip = (Number(page) - 1) * take;
            const [total, items] = await Promise.all([
                prisma_1.prisma.classRequest.count({ where }),
                prisma_1.prisma.classRequest.findMany({
                    where,
                    take,
                    skip,
                    orderBy: { created_at: 'desc' },
                    include: {
                        subject: { select: { name: true } },
                        _count: { select: { applications: true } },
                    },
                }),
            ]);
            // Danh sách công khai: không trả số điện thoại / email của học viên
            const formattedItems = items.map((cls) => hideClassRequestContact(formatClassRequestResponse(cls)));
            return res.json({
                total,
                page: Number(page),
                limit: take,
                totalPages: Math.ceil(total / take),
                data: formattedItems,
            });
        }
        catch (error) {
            console.error('Error fetching open classes:', error);
            return res.status(500).json({ message: 'Lỗi khi lấy danh sách lớp chưa giao.', error: error.message });
        }
    },
    // 3. Lấy chi tiết 1 lớp học
    async getDetail(req, res) {
        try {
            const id = String(req.params.id || '').trim();
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            let classRequest = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
                include: {
                    subject: { select: { name: true } },
                    applications: {
                        orderBy: { created_at: 'desc' },
                        include: {
                            tutor: {
                                include: {
                                    certificates: true,
                                    user: { select: { email: true } },
                                },
                            },
                        },
                    },
                    payments: true,
                },
            });
            if (!classRequest) {
                const offlineClass = await prisma_1.prisma.offlineClass.findFirst({
                    where: isUuid
                        ? { OR: [{ class_id: id }, { class_offline_code: id }] }
                        : { class_offline_code: id },
                    include: {
                        tutor: { select: { tutor_id: true, full_name: true, phone: true, avatar_url: true } },
                        student: { select: { student_id: true, full_name: true, phone: true } },
                        payments: true,
                        refund_tickets: {
                            include: {
                                requester: {
                                    select: {
                                        user_id: true,
                                        email: true,
                                        role: true,
                                        student_profile: { select: { full_name: true, phone: true } },
                                        tutor_profile: { select: { full_name: true, phone: true, tutor_code: true } },
                                        admin_profile: { select: { full_name: true, phone: true } },
                                    },
                                },
                            },
                        },
                    },
                });
                if (offlineClass) {
                    let extraSubName = '';
                    if (offlineClass.subject_id) {
                        const sub = await prisma_1.prisma.subject.findUnique({ where: { subject_id: offlineClass.subject_id } });
                        if (sub)
                            extraSubName = sub.name;
                    }
                    const offlineData = {
                        ...formatOfflineClassResponse(offlineClass, extraSubName),
                        is_active_offline_class: true,
                        tutor: offlineClass.tutor,
                        student: offlineClass.student,
                        payments: offlineClass.payments,
                        refund_tickets: offlineClass.refund_tickets,
                    };
                    // API công khai: chỉ Admin mới xem được thông tin liên hệ, thanh toán và yêu cầu hoàn tiền
                    if (req.user?.role !== 'admin') {
                        return res.json({
                            data: {
                                ...offlineData,
                                phone: undefined,
                                email: undefined,
                                assigned_tutor: offlineClass.tutor ? { full_name: offlineClass.tutor.full_name } : undefined,
                                tutor: offlineClass.tutor
                                    ? { tutor_id: offlineClass.tutor.tutor_id, full_name: offlineClass.tutor.full_name, avatar_url: offlineClass.tutor.avatar_url }
                                    : offlineClass.tutor,
                                student: offlineClass.student ? { full_name: offlineClass.student.full_name } : offlineClass.student,
                                payments: undefined,
                                refund_tickets: undefined,
                            },
                        });
                    }
                    return res.json({ data: offlineData });
                }
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học.' });
            }
            const reqUser = req.user;
            const isAdmin = reqUser?.role === 'admin';
            const sanitizedApplications = (classRequest.applications || []).map((app) => ({
                ...app,
                applicant_phone: isAdmin ? (app.applicant_phone || app.tutor?.phone || '') : undefined,
                tutor: app.tutor
                    ? {
                        tutor_id: app.tutor.tutor_id,
                        tutor_code: app.tutor.tutor_code || '',
                        full_name: app.tutor.full_name || '',
                        avatar_url: app.tutor.avatar_url || '',
                        phone: isAdmin ? (app.tutor.phone || app.applicant_phone || '') : undefined,
                        email: isAdmin ? app.tutor.user?.email : undefined,
                        university: app.tutor.university || '',
                        major: app.tutor.major || '',
                        current_role: app.tutor.current_role || '',
                        experience_years: app.tutor.experience_years || 0,
                        rating: app.tutor.rating ? Number(app.tutor.rating) : 0,
                        certificates: app.tutor.certificates || [],
                    }
                    : undefined,
            }));
            const selTutorMap = await buildSelectedTutorMap([classRequest]);
            return res.json({
                data: {
                    ...(isAdmin
                        ? formatClassRequestResponse(classRequest, selTutorMap)
                        : hideClassRequestContact(formatClassRequestResponse(classRequest, selTutorMap))),
                    is_active_offline_class: false,
                    applications: sanitizedApplications,
                    payments: isAdmin ? classRequest.payments : undefined,
                },
            });
        }
        catch (error) {
            console.error('Error fetching class detail:', error);
            return res.status(500).json({ message: 'Lỗi khi lấy chi tiết lớp học.', error: error.message });
        }
    },
    // 4. Gia sư đăng ký ứng tuyển nhận lớp
    async apply(req, res) {
        try {
            const id = String(req.params.id || '').trim();
            const { applicant_phone, available_date, available_from, notes } = req.body;
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const classRequest = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
            });
            if (!classRequest) {
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học.' });
            }
            if (classRequest.status !== 'OPEN') {
                return res.status(400).json({ message: 'Lớp học này hiện không ở trạng thái mở ứng tuyển (OPEN).' });
            }
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản Gia sư để ứng tuyển.' });
            }
            if (user.role !== 'tutor') {
                return res.status(403).json({ message: 'Chỉ tài khoản Gia sư mới có thể đăng ký nhận lớp dạy.' });
            }
            const tutorProfile = await prisma_1.prisma.tutorProfile.findUnique({
                where: { user_id: user.user_id },
            });
            const dateVal = available_from || available_date;
            if (!dateVal) {
                return res.status(400).json({ message: 'Vui lòng chọn thời gian có thể nhận lớp hợp lệ.' });
            }
            const parsedDate = new Date(dateVal);
            if (isNaN(parsedDate.getTime())) {
                return res.status(400).json({ message: 'Vui lòng chọn thời gian có thể nhận lớp hợp lệ.' });
            }
            const finalPhone = applicant_phone || tutorProfile?.phone || user.email || 'Chưa cập nhật SĐT';
            const normalizedNotes = notes ? String(notes).trim() : null;
            let application;
            if (tutorProfile?.tutor_id) {
                const existingApps = await prisma_1.prisma.classApplication.findMany({
                    where: {
                        class_request_id: classRequest.request_id,
                        tutor_id: tutorProfile.tutor_id,
                    },
                    select: {
                        application_id: true,
                        status: true,
                        created_at: true,
                        updated_at: true,
                    },
                });
                const decision = (0, offlineClassReapply_util_1.classifyExistingTutorApplication)(existingApps);
                if (decision.action === 'block_active') {
                    return res.status(400).json({
                        message: 'Bạn đã đăng ký ứng tuyển lớp học này và đơn đang chờ xét duyệt.',
                    });
                }
                if (decision.action === 'reactivate') {
                    application = await prisma_1.prisma.classApplication.update({
                        where: { application_id: decision.application.application_id },
                        data: {
                            applicant_phone: finalPhone,
                            available_from: parsedDate,
                            notes: normalizedNotes,
                            status: 'PENDING',
                            updated_at: new Date(),
                        },
                    });
                }
                else {
                    application = await prisma_1.prisma.classApplication.create({
                        data: {
                            class_request_id: classRequest.request_id,
                            tutor_id: tutorProfile.tutor_id,
                            applicant_phone: finalPhone,
                            available_from: parsedDate,
                            notes: normalizedNotes,
                            status: 'PENDING',
                        },
                    });
                }
            }
            else {
                application = await prisma_1.prisma.classApplication.create({
                    data: {
                        class_request_id: classRequest.request_id,
                        tutor_id: null,
                        applicant_phone: finalPhone,
                        available_from: parsedDate,
                        notes: normalizedNotes,
                        status: 'PENDING',
                    },
                });
            }
            return res.status(201).json({
                message: 'Đăng ký ứng tuyển thành công! Trung tâm sẽ xem xét và giao lớp.',
                data: application,
            });
        }
        catch (error) {
            console.error('Error applying for class:', error);
            return res.status(500).json({ message: 'Lỗi khi đăng ký nhận lớp.', error: error.message });
        }
    },
    // 5. Admin Lấy danh sách bài yêu cầu (gộp cả ClassRequest và OfflineClass)
    async adminGetAll(req, res) {
        try {
            const { status, search, page = 1, limit = 50 } = req.query;
            const searchStr = search ? String(search).trim().replace(/^MS:\s*/i, '') : '';
            const take = Number(limit);
            const skip = (Number(page) - 1) * take;
            const statusStr = status ? String(status) : 'all';
            // Neu filter theo tab OfflineClass cu the:
            if (statusStr === 'OFFLINE_ACTIVE' || statusStr === 'OFFLINE_CANCELLED') {
                const targetStatus = statusStr === 'OFFLINE_ACTIVE' ? 'ACTIVE' : 'CANCELLED';
                const offlineClassWhere = { status: targetStatus };
                let matchingSubjectIds = [];
                if (searchStr) {
                    const matchingSubjects = await prisma_1.prisma.subject.findMany({
                        where: { name: { contains: searchStr, mode: 'insensitive' } },
                        select: { subject_id: true },
                    });
                    matchingSubjectIds = matchingSubjects.map((s) => s.subject_id);
                    offlineClassWhere.OR = [
                        { class_offline_code: { contains: searchStr, mode: 'insensitive' } },
                        { student_name: { contains: searchStr, mode: 'insensitive' } },
                        { phone: { contains: searchStr, mode: 'insensitive' } },
                        { address_detail: { contains: searchStr, mode: 'insensitive' } },
                        { district: { contains: searchStr, mode: 'insensitive' } },
                        ...(matchingSubjectIds.length > 0 ? [{ subject_id: { in: matchingSubjectIds } }] : []),
                    ];
                }
                const [total, items] = await Promise.all([
                    prisma_1.prisma.offlineClass.count({ where: offlineClassWhere }),
                    prisma_1.prisma.offlineClass.findMany({
                        where: offlineClassWhere,
                        take,
                        skip,
                        orderBy: { created_at: 'desc' },
                        include: {
                            tutor: { select: { full_name: true, phone: true } },
                            refund_tickets: {
                                include: {
                                    requester: {
                                        select: {
                                            user_id: true,
                                            email: true,
                                            role: true,
                                            student_profile: { select: { full_name: true, phone: true } },
                                            tutor_profile: { select: { full_name: true, phone: true, tutor_code: true } },
                                            admin_profile: { select: { full_name: true, phone: true } },
                                        },
                                    },
                                },
                            },
                        },
                    }),
                ]);
                const ocSubIds = items.map((i) => i.subject_id).filter(Boolean);
                const ocSubs = ocSubIds.length > 0
                    ? await prisma_1.prisma.subject.findMany({ where: { subject_id: { in: ocSubIds } } })
                    : [];
                const ocSubMap = new Map(ocSubs.map((s) => [s.subject_id, s.name]));
                const formattedItems = items.map((cls) => formatOfflineClassResponse(cls, cls.subject_id ? ocSubMap.get(cls.subject_id) : undefined));
                return res.json({
                    total,
                    page: Number(page),
                    limit: take,
                    totalPages: Math.ceil(total / take),
                    data: formattedItems,
                });
            }
            // Neu filter theo tab ClassRequest cu the (khac 'all'):
            if (statusStr !== 'all') {
                const classRequestWhere = { status: statusStr };
                if (searchStr) {
                    const searchGradeEnum = mapToGradeLevel(searchStr);
                    classRequestWhere.OR = [
                        { class_code: { contains: searchStr, mode: 'insensitive' } },
                        { student_name: { contains: searchStr, mode: 'insensitive' } },
                        { phone: { contains: searchStr, mode: 'insensitive' } },
                        { address_detail: { contains: searchStr, mode: 'insensitive' } },
                        { district: { contains: searchStr, mode: 'insensitive' } },
                        { province: { contains: searchStr, mode: 'insensitive' } },
                        { subject: { name: { contains: searchStr, mode: 'insensitive' } } },
                        ...(searchGradeEnum ? [{ grade_level: searchGradeEnum }] : []),
                    ];
                }
                const [total, items] = await Promise.all([
                    prisma_1.prisma.classRequest.count({ where: classRequestWhere }),
                    prisma_1.prisma.classRequest.findMany({
                        where: classRequestWhere,
                        take,
                        skip,
                        orderBy: { created_at: 'desc' },
                        include: {
                            subject: { select: { name: true } },
                            payments: true,
                            _count: { select: { applications: true } },
                        },
                    }),
                ]);
                const selTutorMap = await buildSelectedTutorMap(items);
                const formattedItems = items.map((cls) => formatClassRequestResponse(cls, selTutorMap));
                return res.json({
                    total,
                    page: Number(page),
                    limit: take,
                    totalPages: Math.ceil(total / take),
                    data: formattedItems,
                });
            }
            // Khi status === 'all': query ca ClassRequest va OfflineClass roi merge & sort
            const classRequestWhere = {};
            const offlineClassWhere = {};
            if (searchStr) {
                const searchGradeEnum = mapToGradeLevel(searchStr);
                classRequestWhere.OR = [
                    { class_code: { contains: searchStr, mode: 'insensitive' } },
                    { student_name: { contains: searchStr, mode: 'insensitive' } },
                    { phone: { contains: searchStr, mode: 'insensitive' } },
                    { address_detail: { contains: searchStr, mode: 'insensitive' } },
                    { district: { contains: searchStr, mode: 'insensitive' } },
                    { province: { contains: searchStr, mode: 'insensitive' } },
                    { subject: { name: { contains: searchStr, mode: 'insensitive' } } },
                    ...(searchGradeEnum ? [{ grade_level: searchGradeEnum }] : []),
                ];
                const matchingSubjects = await prisma_1.prisma.subject.findMany({
                    where: { name: { contains: searchStr, mode: 'insensitive' } },
                    select: { subject_id: true },
                });
                const matchingSubjectIds = matchingSubjects.map((s) => s.subject_id);
                offlineClassWhere.OR = [
                    { class_offline_code: { contains: searchStr, mode: 'insensitive' } },
                    { student_name: { contains: searchStr, mode: 'insensitive' } },
                    { phone: { contains: searchStr, mode: 'insensitive' } },
                    { address_detail: { contains: searchStr, mode: 'insensitive' } },
                    { district: { contains: searchStr, mode: 'insensitive' } },
                    { province: { contains: searchStr, mode: 'insensitive' } },
                    ...(matchingSubjectIds.length > 0 ? [{ subject_id: { in: matchingSubjectIds } }] : []),
                    ...(searchGradeEnum ? [{ grade_level: searchGradeEnum }] : []),
                ];
            }
            const [crTotal, crItems, ocTotal, ocItems] = await Promise.all([
                prisma_1.prisma.classRequest.count({ where: classRequestWhere }),
                prisma_1.prisma.classRequest.findMany({
                    where: classRequestWhere,
                    orderBy: { created_at: 'desc' },
                    include: {
                        subject: { select: { name: true } },
                        payments: true,
                        _count: { select: { applications: true } },
                    },
                }),
                prisma_1.prisma.offlineClass.count({ where: offlineClassWhere }),
                prisma_1.prisma.offlineClass.findMany({
                    where: offlineClassWhere,
                    orderBy: { created_at: 'desc' },
                    include: {
                        tutor: { select: { full_name: true, phone: true } },
                        refund_tickets: {
                            include: {
                                requester: {
                                    select: {
                                        user_id: true,
                                        email: true,
                                        role: true,
                                        student_profile: { select: { full_name: true, phone: true } },
                                        tutor_profile: { select: { full_name: true, phone: true, tutor_code: true } },
                                        admin_profile: { select: { full_name: true, phone: true } },
                                    },
                                },
                            },
                        },
                    },
                }),
            ]);
            const ocSubIds = ocItems.map((i) => i.subject_id).filter(Boolean);
            const ocSubs = ocSubIds.length > 0
                ? await prisma_1.prisma.subject.findMany({ where: { subject_id: { in: ocSubIds } } })
                : [];
            const ocSubMap = new Map(ocSubs.map((s) => [s.subject_id, s.name]));
            const crTutorMap = await buildSelectedTutorMap(crItems);
            const formattedCr = crItems.map((cls) => formatClassRequestResponse(cls, crTutorMap));
            const formattedOc = ocItems.map((cls) => formatOfflineClassResponse(cls, cls.subject_id ? ocSubMap.get(cls.subject_id) : undefined));
            const merged = [...formattedCr, ...formattedOc].sort((a, b) => {
                const dateA = new Date(a.created_at || 0).getTime();
                const dateB = new Date(b.created_at || 0).getTime();
                return dateB - dateA;
            });
            const total = crTotal + ocTotal;
            const paginatedData = merged.slice(skip, skip + take);
            return res.json({
                total,
                page: Number(page),
                limit: take,
                totalPages: Math.ceil(total / take),
                data: paginatedData,
            });
        }
        catch (error) {
            console.error('Error admin get class requests:', error);
            return res.status(500).json({ message: 'Lỗi khi lấy danh sách yêu cầu lớp phía Admin.', error: error.message });
        }
    },
    // 6. Admin Duyệt mở lớp (PENDING_ADMIN -> WAITING_TUTOR_CONFIRM hoặc OPEN)
    async adminApproveOpen(req, res) {
        try {
            const id = String(req.params.id || '').trim();
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const existingClass = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
            });
            if (!existingClass) {
                return res.status(404).json({ message: 'Không tìm thấy lớp học.' });
            }
            if (existingClass.status === 'CANCELLED' || existingClass.status === 'EXPIRED') {
                return res.status(400).json({ message: `Lớp học đã ở trạng thái ${existingClass.status}, không thể mở duyệt.` });
            }
            const selCode = existingClass.selected_tutor_code ? String(existingClass.selected_tutor_code).trim() : '';
            let targetTutor = null;
            if (selCode) {
                targetTutor = await prisma_1.prisma.tutorProfile.findFirst({
                    where: { tutor_code: { equals: selCode, mode: 'insensitive' } },
                });
            }
            if (targetTutor) {
                const updated = await prisma_1.prisma.classRequest.update({
                    where: { request_id: existingClass.request_id },
                    data: { status: 'WAITING_TUTOR_CONFIRM' },
                });
                return res.json({
                    message: `Đã duyệt yêu cầu bài đăng! Hệ thống đã chuyển sang gửi lời mời trực tiếp đến Gia sư MS:${targetTutor.tutor_code || selCode}.`,
                    data: formatClassRequestResponse(updated),
                });
            }
            else {
                const updated = await prisma_1.prisma.classRequest.update({
                    where: { request_id: existingClass.request_id },
                    data: { status: 'OPEN' },
                });
                return res.json({
                    message: 'Đã duyệt mở lớp công khai (OPEN) thành công!',
                    data: formatClassRequestResponse(updated),
                });
            }
        }
        catch (error) {
            console.error('Error admin approving class:', error);
            return res.status(500).json({ message: 'Lỗi khi duyệt mở lớp.', error: error.message });
        }
    },
    // 6b. Admin Từ chối bài đăng tìm gia sư (PENDING_ADMIN -> REJECTED)
    async adminRejectClass(req, res) {
        try {
            const id = String(req.params.id || '').trim();
            const { admin_note } = req.body;
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const existingClass = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
            });
            if (!existingClass) {
                return res.status(404).json({ message: 'Không tìm thấy lớp học.' });
            }
            if (['CANCELLED', 'EXPIRED', 'REJECTED'].includes(existingClass.status)) {
                return res.status(400).json({ message: `Lớp học đã ở trạng thái ${existingClass.status}, không thể từ chối.` });
            }
            const updated = await prisma_1.prisma.classRequest.update({
                where: { request_id: existingClass.request_id },
                data: {
                    status: 'REJECTED',
                    admin_note: admin_note ? String(admin_note).trim() : 'Admin từ chối bài đăng.',
                },
            });
            return res.json({
                message: 'Đã từ chối bài đăng tìm gia sư thành công.',
                data: formatClassRequestResponse(updated),
            });
        }
        catch (error) {
            console.error('Error admin rejecting class:', error);
            return res.status(500).json({ message: 'Lỗi khi từ chối bài đăng.', error: error.message });
        }
    },
    // 6c. Gia sư Phản hồi Lời mời chỉ định trực tiếp (WAITING_TUTOR_CONFIRM -> ACCEPT hoặc DECLINE)
    async tutorRespondDirectClass(req, res) {
        try {
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản Gia sư.' });
            }
            const id = String(req.params.id || '').trim();
            const { action } = req.body;
            if (!['ACCEPT', 'DECLINE'].includes(action)) {
                return res.status(400).json({ message: 'Hành động không hợp lệ (ACCEPT hoặc DECLINE).' });
            }
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const classRequest = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
                include: { student: { select: { user_id: true } } },
            });
            if (!classRequest) {
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học.' });
            }
            if (classRequest.status !== 'WAITING_TUTOR_CONFIRM' && classRequest.status !== 'OPEN') {
                return res.status(400).json({ message: `Lớp học ở trạng thái ${classRequest.status}, không thể thực hiện thao tác này.` });
            }
            const tutorProfile = await prisma_1.prisma.tutorProfile.findUnique({
                where: { user_id: user.user_id },
            });
            if (!tutorProfile) {
                return res.status(403).json({ message: 'Không tìm thấy hồ sơ Gia sư của bạn.' });
            }
            const tutorCode = tutorProfile.tutor_code ? String(tutorProfile.tutor_code).trim().toLowerCase() : '';
            const tutorPhone = tutorProfile.phone ? String(tutorProfile.phone).trim() : '';
            const selCode = classRequest.selected_tutor_code ? String(classRequest.selected_tutor_code).trim().toLowerCase() : '';
            const isDirectedToMe = selCode !== '' && ((tutorCode && selCode.includes(tutorCode)) ||
                (tutorPhone && selCode.includes(tutorPhone)));
            if (!isDirectedToMe) {
                return res.status(403).json({ message: 'Bạn không phải Gia sư được chỉ định trực tiếp cho lớp này.' });
            }
            if (action === 'DECLINE') {
                if (classRequest.status === 'WAITING_PAYMENT') {
                    const resEscrow = await resolveEscrowExpiration(classRequest.request_id, 'TUTOR');
                    if (!resEscrow) {
                        return res.status(409).json({ message: 'Lớp học vừa được xử lý ở nơi khác, vui lòng tải lại trang.' });
                    }
                    return res.json({
                        message: 'Bạn đã từ chối nhận lớp chỉ định. Hệ thống đã hoàn 100% học phí về ví Học viên và chuyển bài đăng sang công khai (OPEN).',
                        data: formatClassRequestResponse(resEscrow?.updated || classRequest),
                    });
                }
                const updated = await prisma_1.prisma.classRequest.update({
                    where: { request_id: classRequest.request_id },
                    data: {
                        status: 'OPEN',
                        selected_tutor_code: null,
                        payment_deadline: null,
                    },
                });
                return res.json({
                    message: 'Bạn đã từ chối nhận lớp chỉ định. Yêu cầu đã được chuyển sang bài đăng công khai (OPEN).',
                    data: formatClassRequestResponse(updated),
                });
            }
            let studentUserId = classRequest.student?.user_id || null;
            if (!studentUserId && classRequest.student_id) {
                const studentProfile = await prisma_1.prisma.studentProfile.findUnique({
                    where: { student_id: classRequest.student_id },
                    select: { user_id: true },
                });
                studentUserId = studentProfile?.user_id || null;
            }
            if (!studentUserId && classRequest.email) {
                const userByEmail = await prisma_1.prisma.user.findFirst({
                    where: { email: { equals: classRequest.email, mode: 'insensitive' } },
                    select: { user_id: true },
                });
                studentUserId = userByEmail?.user_id || null;
            }
            if (!studentUserId) {
                return res.status(400).json({ message: 'Lớp học này chưa có tài khoản Học viên liên kết để tạo nghĩa vụ nộp học phí escrow.' });
            }
            const policy = await (0, systemConfig_service_1.getPolicySettings)();
            const salary = Number(classRequest.class_salary || 0);
            const commissionAmount = (0, systemConfig_service_1.computePercentAmount)(salary, policy.commissionRatePercent);
            const paymentDeadline = (0, systemConfig_service_1.computeEscrowPaymentDeadline)(new Date(), policy);
            const effectiveHours = Math.round((0, systemConfig_service_1.getEffectiveEscrowDeadlineMinutes)(policy) / 60);
            let existingApp = await prisma_1.prisma.classApplication.findFirst({
                where: { class_request_id: classRequest.request_id, tutor_id: tutorProfile.tutor_id },
                orderBy: { updated_at: 'desc' },
            });
            if (!existingApp) {
                existingApp = await prisma_1.prisma.classApplication.create({
                    data: {
                        class_request_id: classRequest.request_id,
                        tutor_id: tutorProfile.tutor_id,
                        applicant_phone: tutorProfile.phone || user.email || '',
                        available_from: new Date(),
                        notes: 'Gia sư nhận lời mời chỉ định trực tiếp',
                        status: 'APPROVED',
                    },
                });
            }
            else {
                await prisma_1.prisma.classApplication.update({
                    where: { application_id: existingApp.application_id },
                    data: { status: 'APPROVED', updated_at: new Date() },
                });
            }
            const [updatedClass] = await prisma_1.prisma.$transaction([
                prisma_1.prisma.classRequest.update({
                    where: { request_id: classRequest.request_id },
                    data: {
                        status: 'WAITING_PAYMENT',
                        payment_deadline: paymentDeadline,
                        selected_tutor_code: tutorProfile.tutor_code,
                    },
                }),
                prisma_1.prisma.offlineClassPayment.create({
                    data: {
                        class_request_id: classRequest.request_id,
                        payer_user_id: studentUserId,
                        type: 'STUDENT_TUITION',
                        status: 'PENDING',
                        required_amount: salary,
                    },
                }),
                prisma_1.prisma.offlineClassPayment.create({
                    data: {
                        class_request_id: classRequest.request_id,
                        payer_user_id: user.user_id,
                        type: 'TUTOR_PLACEMENT_FEE',
                        status: 'PENDING',
                        required_amount: commissionAmount,
                    },
                }),
            ]);
            return res.json({
                message: `Bạn đã đồng ý nhận lớp chỉ định! Hệ thống chuyển sang đếm ngược ${effectiveHours}h nộp tiền giữ chỗ (Escrow).`,
                data: formatClassRequestResponse(updatedClass),
            });
        }
        catch (error) {
            console.error('Error in tutorRespondDirectClass:', error);
            return res.status(500).json({ message: 'Lỗi khi phản hồi nhận lớp chỉ định.', error: error.message });
        }
    },
    // 7. Admin Duyệt chọn Gia sư nhận lớp -> Giao lớp (chuyển sang WAITING_PAYMENT và TẠO 2 NGHĨA VỤ ESCROW PAYMENT)
    async adminAssignTutor(req, res) {
        try {
            const id = String(req.params.id || '').trim();
            const { tutor_id, tutor_code, application_id } = req.body;
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const existingClass = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
                include: {
                    student: { select: { user_id: true } },
                },
            });
            if (!existingClass) {
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học.' });
            }
            if (['CANCELLED', 'EXPIRED'].includes(existingClass.status)) {
                return res.status(400).json({ message: `Lớp học đã ở trạng thái ${existingClass.status}, không thể giao gia sư.` });
            }
            let selectedTutorProfile = null;
            let targetApplicationId = application_id || null;
            if (tutor_id) {
                selectedTutorProfile = await prisma_1.prisma.tutorProfile.findUnique({ where: { tutor_id } });
            }
            else if (tutor_code) {
                selectedTutorProfile = await prisma_1.prisma.tutorProfile.findFirst({ where: { tutor_code: String(tutor_code).trim() } });
            }
            else if (application_id) {
                const app = await prisma_1.prisma.classApplication.findUnique({ where: { application_id } });
                if (app && app.tutor_id) {
                    selectedTutorProfile = await prisma_1.prisma.tutorProfile.findUnique({ where: { tutor_id: app.tutor_id } });
                }
            }
            if (!selectedTutorProfile) {
                return res.status(400).json({ message: 'Vui lòng chọn thông tin Gia sư hợp lệ để giao lớp.' });
            }
            if (!targetApplicationId && selectedTutorProfile) {
                const existingApp = await prisma_1.prisma.classApplication.findFirst({
                    where: {
                        class_request_id: existingClass.request_id,
                        tutor_id: selectedTutorProfile.tutor_id,
                    },
                    orderBy: { updated_at: 'desc' },
                });
                if (existingApp) {
                    targetApplicationId = existingApp.application_id;
                }
            }
            let studentUserId = existingClass.student?.user_id || null;
            if (!studentUserId && existingClass.student_id) {
                const studentProfile = await prisma_1.prisma.studentProfile.findUnique({
                    where: { student_id: existingClass.student_id },
                    select: { user_id: true },
                });
                studentUserId = studentProfile?.user_id || null;
            }
            if (!studentUserId && existingClass.email) {
                const userByEmail = await prisma_1.prisma.user.findFirst({
                    where: { email: { equals: existingClass.email, mode: 'insensitive' } },
                    select: { user_id: true },
                });
                studentUserId = userByEmail?.user_id || null;
            }
            if (!studentUserId) {
                return res.status(400).json({ message: 'Lớp học này chưa có tài khoản Học viên liên kết để tạo nghĩa vụ nộp học phí escrow.' });
            }
            const policy = await (0, systemConfig_service_1.getPolicySettings)();
            const tutorUserId = selectedTutorProfile.user_id;
            const salary = Number(existingClass.class_salary || 0);
            const commissionAmount = (0, systemConfig_service_1.computePercentAmount)(salary, policy.commissionRatePercent);
            // Khoản tiền đã đóng của lượt giao trước: học phí học viên vẫn dùng tiếp; phí nhận lớp của gia sư cũ
            // phải hoàn lại (nếu không sẽ bị kẹt, và lớp có thể kích hoạt cho gia sư mới dù gia sư mới chưa đóng phí).
            const paidPayments = await prisma_1.prisma.offlineClassPayment.findMany({
                where: { class_request_id: existingClass.request_id, status: 'PAID' },
            });
            const studentAlreadyPaid = paidPayments.some((p) => p.type === 'STUDENT_TUITION');
            const paidTutorFees = paidPayments.filter((p) => p.type === 'TUTOR_PLACEMENT_FEE');
            const newTutorAlreadyPaid = paidTutorFees.some((p) => p.payer_user_id === tutorUserId);
            const oldTutorFeesToRefund = paidTutorFees.filter((p) => p.payer_user_id !== tutorUserId);
            const [updatedClass] = await prisma_1.prisma.$transaction([
                prisma_1.prisma.classRequest.update({
                    where: { request_id: existingClass.request_id },
                    data: {
                        status: 'WAITING_PAYMENT',
                        payment_deadline: (0, systemConfig_service_1.computeEscrowPaymentDeadline)(new Date(), policy),
                        selected_tutor_code: selectedTutorProfile.tutor_code,
                    },
                }),
                // Expire any stale pending escrow payments for this class request before creating new ones
                prisma_1.prisma.offlineClassPayment.updateMany({
                    where: {
                        class_request_id: existingClass.request_id,
                        status: 'PENDING',
                    },
                    data: { status: 'EXPIRED' },
                }),
                // Expire any stale approved application on this class request before approving the selected tutor
                prisma_1.prisma.classApplication.updateMany({
                    where: {
                        class_request_id: existingClass.request_id,
                        status: { in: ['APPROVED', 'APPROVED_WAITING_FEE'] },
                        ...(targetApplicationId ? { application_id: { not: targetApplicationId } } : {}),
                    },
                    data: { status: 'EXPIRED', updated_at: new Date() },
                }),
                ...(targetApplicationId
                    ? [
                        prisma_1.prisma.classApplication.update({
                            where: { application_id: targetApplicationId },
                            data: { status: 'APPROVED', updated_at: new Date() },
                        }),
                    ]
                    : [
                        prisma_1.prisma.classApplication.create({
                            data: {
                                class_request_id: existingClass.request_id,
                                tutor_id: selectedTutorProfile.tutor_id,
                                applicant_phone: selectedTutorProfile.phone || 'Admin giao trực tiếp',
                                available_from: new Date(),
                                notes: 'Admin giao lớp trực tiếp',
                                status: 'APPROVED',
                            },
                        }),
                    ]),
                ...(studentAlreadyPaid
                    ? []
                    : [
                        prisma_1.prisma.offlineClassPayment.create({
                            data: {
                                class_request_id: existingClass.request_id,
                                payer_user_id: studentUserId,
                                type: 'STUDENT_TUITION',
                                status: 'PENDING',
                                required_amount: salary,
                            },
                        }),
                    ]),
                ...(newTutorAlreadyPaid
                    ? []
                    : [
                        prisma_1.prisma.offlineClassPayment.create({
                            data: {
                                class_request_id: existingClass.request_id,
                                payer_user_id: tutorUserId,
                                type: 'TUTOR_PLACEMENT_FEE',
                                status: 'PENDING',
                                required_amount: commissionAmount,
                            },
                        }),
                    ]),
            ]);
            // Hoàn 100% phí nhận lớp cho gia sư cũ (Admin đổi gia sư, không phải lỗi của gia sư cũ)
            for (const oldFee of oldTutorFeesToRefund) {
                const refundAmt = Number(oldFee.paid_amount || oldFee.required_amount || 0);
                try {
                    await refundEscrowPaymentOnce({
                        paymentId: oldFee.payment_id,
                        userId: oldFee.payer_user_id,
                        amount: refundAmt,
                        description: `Hoàn tiền 100% phí nhận lớp escrow MS:${existingClass.class_code || existingClass.request_id.slice(0, 8)} do Admin giao lớp cho gia sư khác`,
                        logTag: 'adminAssignTutor',
                    });
                }
                catch (refundErr) {
                    console.error(`[adminAssignTutor] Không hoàn được phí nhận lớp ${oldFee.payment_id} cho gia sư cũ:`, refundErr);
                }
            }
            // Cả 2 bên đều đã đóng đủ (giao lại đúng gia sư đã đóng phí) ➜ kích hoạt lớp luôn
            if (studentAlreadyPaid && newTutorAlreadyPaid) {
                const activated = await checkAndActivateOfflineClass(existingClass.request_id);
                if (activated) {
                    return res.json({
                        message: 'Giao lớp thành công! Cả 2 bên đã đóng đủ tiền giữ chỗ — Lớp học chính thức được kích hoạt (ACTIVE).',
                        data: { activated: true, offline_class: activated },
                    });
                }
            }
            return res.json({
                message: 'Giao lớp thành công! Hệ thống đã khởi tạo 2 nghĩa vụ tiền giữ chỗ (Escrow) chờ Học viên và Gia sư thanh toán.',
                data: formatClassRequestResponse(updatedClass),
            });
        }
        catch (error) {
            console.error('Error assigning tutor:', error);
            return res.status(500).json({ message: 'Lỗi khi giao lớp cho gia sư.', error: error.message });
        }
    },
    // 8. Gia sư thanh toán phí nhận lớp escrow (TUTOR_PLACEMENT_FEE)
    async payCommission(req, res) {
        try {
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản Gia sư.' });
            }
            const id = String(req.params.id || '').trim();
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const classRequest = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
                include: {
                    subject: { select: { name: true } },
                    applications: {
                        where: { status: { in: ['APPROVED', 'APPROVED_WAITING_FEE'] } },
                        select: { tutor_id: true },
                    },
                },
            });
            if (!classRequest) {
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học.' });
            }
            const commissionEligibility = (0, offlineClassReapply_util_1.validateEscrowPaymentEligibility)({
                classStatus: classRequest.status,
                paymentDeadline: classRequest.payment_deadline,
            });
            if (!commissionEligibility.ok) {
                if (commissionEligibility.reason === 'deadline_expired') {
                    await resolveEscrowExpiration(classRequest.request_id).catch((err) => console.error('[payCommission] resolveEscrowExpiration failed:', err));
                }
                return res.status(400).json({
                    error: commissionEligibility.reason,
                    message: commissionEligibility.message,
                });
            }
            const tutorProfile = await prisma_1.prisma.tutorProfile.findUnique({
                where: { user_id: user.user_id },
                select: { tutor_id: true, tutor_code: true },
            });
            const alreadyPaidTutorFee = await prisma_1.prisma.offlineClassPayment.findFirst({
                where: {
                    class_request_id: classRequest.request_id,
                    payer_user_id: user.user_id,
                    type: 'TUTOR_PLACEMENT_FEE',
                    status: 'PAID',
                },
            });
            if (alreadyPaidTutorFee) {
                return res.status(400).json({
                    message: 'Bạn đã hoàn tất đóng phí nhận lớp cho lớp học này rồi.',
                });
            }
            let paymentRecord = await prisma_1.prisma.offlineClassPayment.findFirst({
                where: {
                    class_request_id: classRequest.request_id,
                    payer_user_id: user.user_id,
                    type: 'TUTOR_PLACEMENT_FEE',
                    status: 'PENDING',
                },
                orderBy: { created_at: 'desc' },
            });
            const isApprovedForClass = Boolean(paymentRecord ||
                (tutorProfile?.tutor_id &&
                    (classRequest.applications || []).some((a) => a.tutor_id === tutorProfile.tutor_id)) ||
                (tutorProfile?.tutor_code &&
                    classRequest.selected_tutor_code &&
                    String(classRequest.selected_tutor_code)
                        .toLowerCase()
                        .includes(String(tutorProfile.tutor_code).toLowerCase())));
            if (!isApprovedForClass) {
                return res.status(403).json({
                    message: 'Bạn không phải Gia sư được Admin duyệt giao cho lớp học này.',
                });
            }
            if (!paymentRecord) {
                paymentRecord = await prisma_1.prisma.offlineClassPayment.findFirst({
                    where: {
                        class_request_id: classRequest.request_id,
                        type: 'TUTOR_PLACEMENT_FEE',
                        status: 'PENDING',
                    },
                    orderBy: { created_at: 'desc' },
                });
            }
            if (!paymentRecord) {
                const policy = await (0, systemConfig_service_1.getPolicySettings)();
                const requiredAmount = (0, systemConfig_service_1.computePercentAmount)(Number(classRequest.class_salary || 0), policy.commissionRatePercent);
                paymentRecord = await prisma_1.prisma.offlineClassPayment.create({
                    data: {
                        class_request_id: classRequest.request_id,
                        payer_user_id: user.user_id,
                        type: 'TUTOR_PLACEMENT_FEE',
                        status: 'PENDING',
                        required_amount: requiredAmount,
                    },
                });
            }
            const feeAmount = Number(paymentRecord.required_amount);
            const tutorWallet = await prisma_1.prisma.wallet.findUnique({
                where: { user_id: user.user_id },
            });
            const currentBalance = tutorWallet ? Number(tutorWallet.balance) : 0;
            if (currentBalance < feeAmount) {
                return res.status(400).json({
                    error: 'insufficient_balance',
                    message: `Số dư ví không đủ. Cần ${feeAmount.toLocaleString('vi-VN')} VNĐ, hiện có ${currentBalance.toLocaleString('vi-VN')} VNĐ.`,
                    balance: currentBalance,
                    fee_amount: feeAmount,
                    shortage: feeAmount - currentBalance,
                });
            }
            const subjectName = classRequest.subject?.name || 'Lớp Offline';
            // Toàn bộ trong 1 transaction: khóa khoản phí PENDING -> PAID và trừ ví có điều kiện số dư,
            // để 2 yêu cầu đồng thời không thể cùng trừ tiền hoặc làm ví âm.
            const walletPayResult = await prisma_1.prisma.$transaction(async (tx) => {
                const claim = await tx.offlineClassPayment.updateMany({
                    where: { payment_id: paymentRecord.payment_id, status: 'PENDING' },
                    data: {
                        payer_user_id: user.user_id,
                        status: 'PAID',
                        paid_amount: feeAmount,
                        paid_at: new Date(),
                    },
                });
                if (claim.count === 0)
                    throw new WalletPaymentConflictError('already_paid');
                const debit = await tx.wallet.updateMany({
                    where: { user_id: user.user_id, balance: { gte: feeAmount } },
                    data: { balance: { decrement: feeAmount }, updated_at: new Date() },
                });
                if (debit.count === 0)
                    throw new WalletPaymentConflictError('insufficient_balance');
                const transaction = await tx.transaction.create({
                    data: {
                        user_id: user.user_id,
                        amount: feeAmount,
                        payment_method: 'wallet',
                        category: 'offline_fee',
                        direction: 'debit',
                        description: `Phí nhận lớp escrow MS:${classRequest.class_code} — ${subjectName}`,
                        status: 'success',
                        paid_at: new Date(),
                    },
                });
                await tx.offlineClassPayment.update({
                    where: { payment_id: paymentRecord.payment_id },
                    data: { transaction_id: transaction.transaction_id },
                });
                return transaction;
            }).catch((err) => {
                if (err instanceof WalletPaymentConflictError)
                    return err;
                throw err;
            });
            if (walletPayResult instanceof WalletPaymentConflictError) {
                return res.status(walletPayResult.reason === 'already_paid' ? 409 : 400).json({
                    error: walletPayResult.reason,
                    message: walletPayResult.reason === 'already_paid'
                        ? 'Khoản phí này đã được thanh toán.'
                        : 'Số dư ví không đủ để thanh toán.',
                });
            }
            const activatedOfflineClass = await checkAndActivateOfflineClass(classRequest.request_id);
            return res.json({
                message: activatedOfflineClass
                    ? 'Đã hoàn tất đóng phí nhận lớp! Cả 2 bên đã thanh toán đủ tiền giữ chỗ — Lớp học chính thức được kích hoạt (ACTIVE).'
                    : 'Đã hoàn tất đóng phí nhận lớp! Đang chờ Học viên hoàn tất nộp học phí tháng đầu để khởi tạo lớp chính thức.',
                data: {
                    activated: !!activatedOfflineClass,
                    offline_class: activatedOfflineClass,
                },
            });
        }
        catch (error) {
            console.error('Error in payCommission:', error);
            return res.status(500).json({ message: 'Lỗi khi thanh toán phí nhận lớp.', error: error.message });
        }
    },
    // 8b. Gia sư hủy nhận lớp khi đang ở trạng thái WAITING_PAYMENT
    async cancelTutorAssignment(req, res) {
        try {
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản Gia sư.' });
            }
            const id = String(req.params.id || '').trim();
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const classRequest = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
                include: {
                    applications: true,
                },
            });
            if (!classRequest) {
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học.' });
            }
            if (classRequest.status !== 'WAITING_PAYMENT') {
                return res.status(400).json({ message: 'Lớp học hiện không ở trạng thái chờ thanh toán (WAITING_PAYMENT).' });
            }
            const tutorProfile = await prisma_1.prisma.tutorProfile.findUnique({
                where: { user_id: user.user_id },
            });
            if (!tutorProfile) {
                return res.status(403).json({ message: 'Không tìm thấy hồ sơ Gia sư của bạn.' });
            }
            const approvedApp = (classRequest.applications || []).find((app) => app.status === 'APPROVED');
            const isAssignedTutor = (approvedApp && approvedApp.tutor_id === tutorProfile.tutor_id) ||
                (classRequest.selected_tutor_code &&
                    tutorProfile.tutor_code &&
                    classRequest.selected_tutor_code.toLowerCase().includes(tutorProfile.tutor_code.toLowerCase()));
            if (!isAssignedTutor) {
                return res.status(403).json({ message: 'Bạn không phải gia sư được chọn cho lớp này.' });
            }
            const result = await resolveEscrowExpiration(classRequest.request_id, 'TUTOR');
            if (!result) {
                return res.status(400).json({ message: 'Không thể hủy nhận lớp vào lúc này.' });
            }
            return res.json({
                message: 'Đã hủy nhận lớp thành công. Lớp đã được mở lại để các Gia sư khác ứng tuyển.',
                data: result.updated,
            });
        }
        catch (error) {
            console.error('Error in cancelTutorAssignment:', error);
            return res.status(500).json({ message: 'Lỗi khi hủy nhận lớp.', error: error.message });
        }
    },
    // 9. Học viên thanh toán học phí tháng đầu escrow (STUDENT_TUITION)
    async payStudentTuition(req, res) {
        try {
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản Học viên.' });
            }
            const id = String(req.params.id || '').trim();
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const classRequest = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
                include: { subject: { select: { name: true } } },
            });
            if (!classRequest) {
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học.' });
            }
            const tuitionEligibility = (0, offlineClassReapply_util_1.validateEscrowPaymentEligibility)({
                classStatus: classRequest.status,
                paymentDeadline: classRequest.payment_deadline,
            });
            if (!tuitionEligibility.ok) {
                if (tuitionEligibility.reason === 'deadline_expired') {
                    await resolveEscrowExpiration(classRequest.request_id).catch((err) => console.error('[payStudentTuition] resolveEscrowExpiration failed:', err));
                }
                return res.status(400).json({
                    error: tuitionEligibility.reason,
                    message: tuitionEligibility.message,
                });
            }
            const alreadyPaidTuition = await prisma_1.prisma.offlineClassPayment.findFirst({
                where: {
                    class_request_id: classRequest.request_id,
                    type: 'STUDENT_TUITION',
                    status: 'PAID',
                },
            });
            if (alreadyPaidTuition) {
                return res.status(400).json({
                    message: 'Bạn đã hoàn tất nộp học phí tháng đầu giữ chỗ cho lớp học này rồi.',
                });
            }
            let paymentRecord = await prisma_1.prisma.offlineClassPayment.findFirst({
                where: {
                    class_request_id: classRequest.request_id,
                    type: 'STUDENT_TUITION',
                    status: 'PENDING',
                },
                orderBy: { created_at: 'desc' },
            });
            if (!paymentRecord) {
                const requiredAmount = Number(classRequest.class_salary || 0);
                paymentRecord = await prisma_1.prisma.offlineClassPayment.create({
                    data: {
                        class_request_id: classRequest.request_id,
                        payer_user_id: user.user_id,
                        type: 'STUDENT_TUITION',
                        status: 'PENDING',
                        required_amount: requiredAmount,
                    },
                });
            }
            const tuitionAmount = Number(paymentRecord.required_amount);
            const studentWallet = await prisma_1.prisma.wallet.findUnique({
                where: { user_id: user.user_id },
            });
            const currentBalance = studentWallet ? Number(studentWallet.balance) : 0;
            if (currentBalance < tuitionAmount) {
                return res.status(400).json({
                    error: 'insufficient_balance',
                    message: `Số dư ví không đủ. Cần ${tuitionAmount.toLocaleString('vi-VN')} VNĐ, hiện có ${currentBalance.toLocaleString('vi-VN')} VNĐ.`,
                    balance: currentBalance,
                    tuition_amount: tuitionAmount,
                    shortage: tuitionAmount - currentBalance,
                });
            }
            const subjectName = classRequest.subject?.name || 'Lớp Offline';
            // Toàn bộ trong 1 transaction: khóa khoản phí PENDING -> PAID và trừ ví có điều kiện số dư,
            // để 2 yêu cầu đồng thời không thể cùng trừ tiền hoặc làm ví âm.
            const walletPayResult = await prisma_1.prisma.$transaction(async (tx) => {
                const claim = await tx.offlineClassPayment.updateMany({
                    where: { payment_id: paymentRecord.payment_id, status: 'PENDING' },
                    data: {
                        payer_user_id: user.user_id,
                        status: 'PAID',
                        paid_amount: tuitionAmount,
                        paid_at: new Date(),
                    },
                });
                if (claim.count === 0)
                    throw new WalletPaymentConflictError('already_paid');
                const debit = await tx.wallet.updateMany({
                    where: { user_id: user.user_id, balance: { gte: tuitionAmount } },
                    data: { balance: { decrement: tuitionAmount }, updated_at: new Date() },
                });
                if (debit.count === 0)
                    throw new WalletPaymentConflictError('insufficient_balance');
                const transaction = await tx.transaction.create({
                    data: {
                        user_id: user.user_id,
                        amount: tuitionAmount,
                        payment_method: 'wallet',
                        category: 'offline_tuition',
                        direction: 'debit',
                        description: `Học phí tháng đầu escrow MS:${classRequest.class_code} — ${subjectName}`,
                        status: 'success',
                        paid_at: new Date(),
                    },
                });
                await tx.offlineClassPayment.update({
                    where: { payment_id: paymentRecord.payment_id },
                    data: { transaction_id: transaction.transaction_id },
                });
                return transaction;
            }).catch((err) => {
                if (err instanceof WalletPaymentConflictError)
                    return err;
                throw err;
            });
            if (walletPayResult instanceof WalletPaymentConflictError) {
                return res.status(walletPayResult.reason === 'already_paid' ? 409 : 400).json({
                    error: walletPayResult.reason,
                    message: walletPayResult.reason === 'already_paid'
                        ? 'Khoản phí này đã được thanh toán.'
                        : 'Số dư ví không đủ để thanh toán.',
                });
            }
            const activatedOfflineClass = await checkAndActivateOfflineClass(classRequest.request_id);
            return res.json({
                message: activatedOfflineClass
                    ? 'Đã hoàn tất thanh toán học phí! Cả 2 bên đã nộp đủ tiền giữ chỗ — Lớp học chính thức được kích hoạt (ACTIVE).'
                    : 'Đã hoàn tất thanh toán học phí tháng đầu! Đang chờ Gia sư hoàn tất nộp phí nhận lớp để khởi tạo lớp chính thức.',
                data: {
                    activated: !!activatedOfflineClass,
                    offline_class: activatedOfflineClass,
                },
            });
        }
        catch (error) {
            console.error('Error in payStudentTuition:', error);
            return res.status(500).json({ message: 'Lỗi khi thanh toán học phí.', error: error.message });
        }
    },
    // 9b. Học viên từ chối / hủy lớp trong giai đoạn WAITING_PAYMENT
    async cancelStudentPayment(req, res) {
        try {
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản Học viên.' });
            }
            const id = String(req.params.id || '').trim();
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const classRequest = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid
                    ? { OR: [{ request_id: id }, { class_code: id }] }
                    : { class_code: id },
                include: {
                    student: { select: { user_id: true } },
                    payments: {
                        include: { transaction: true }
                    },
                },
            });
            if (!classRequest) {
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học.' });
            }
            if (classRequest.status !== 'WAITING_PAYMENT') {
                return res.status(400).json({ message: 'Lớp học hiện không ở trạng thái chờ thanh toán (WAITING_PAYMENT).' });
            }
            let studentProfile = null;
            if (user.user_id && uuidRegex.test(String(user.user_id))) {
                studentProfile = await prisma_1.prisma.studentProfile.findUnique({
                    where: { user_id: user.user_id },
                });
            }
            const userRole = String(user.role || '').toLowerCase();
            const isOwner = userRole === 'admin' ||
                (studentProfile && classRequest.student_id === studentProfile.student_id) ||
                (user.email && classRequest.email && String(classRequest.email).trim().toLowerCase() === String(user.email).trim().toLowerCase());
            if (!isOwner) {
                return res.status(403).json({ message: 'Bạn không có quyền hủy yêu cầu lớp học này.' });
            }
            const payments = classRequest.payments || [];
            const studentPayment = payments.find((p) => p.type === 'STUDENT_TUITION' && p.status === 'PAID')
                || payments.find((p) => p.type === 'STUDENT_TUITION' && p.status === 'PENDING')
                || payments.find((p) => p.type === 'STUDENT_TUITION');
            const tutorPayment = payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE' && p.status === 'PAID')
                || payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE' && p.status === 'PENDING')
                || payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE');
            if (studentPayment && studentPayment.status === 'PAID') {
                return res.status(400).json({ message: 'Bạn đã hoàn tất nộp học phí. Không thể từ chối thanh toán ở bước này.' });
            }
            // Khóa lớp trước: chỉ một lượt (học viên từ chối / job hết hạn / gia sư hủy) chuyển được lớp ra khỏi WAITING_PAYMENT
            const classClaim = await prisma_1.prisma.classRequest.updateMany({
                where: { request_id: classRequest.request_id, status: 'WAITING_PAYMENT' },
                data: { status: 'CANCELLED', selected_tutor_code: null },
            });
            if (classClaim.count === 0) {
                return res.status(409).json({ message: 'Lớp học vừa được xử lý ở nơi khác, vui lòng tải lại trang.' });
            }
            if (studentPayment) {
                await expireEscrowPaymentIfUnchanged(studentPayment);
            }
            if (tutorPayment && tutorPayment.status === 'PAID') {
                const refundAmt = Number(tutorPayment.paid_amount || tutorPayment.required_amount || 0);
                let tutorUserId = tutorPayment.payer_user_id || tutorPayment.transaction?.user_id || null;
                if (!tutorUserId) {
                    const approvedApp = await prisma_1.prisma.classApplication.findFirst({
                        where: { class_request_id: classRequest.request_id, status: 'APPROVED' },
                        include: { tutor: { select: { user_id: true } } },
                    });
                    tutorUserId = approvedApp?.tutor?.user_id || null;
                }
                if (!tutorUserId && classRequest.selected_tutor_code) {
                    const tp = await prisma_1.prisma.tutorProfile.findFirst({
                        where: { tutor_code: { equals: String(classRequest.selected_tutor_code).trim(), mode: 'insensitive' } },
                        select: { user_id: true }
                    });
                    tutorUserId = tp?.user_id || null;
                }
                await refundEscrowPaymentOnce({
                    paymentId: tutorPayment.payment_id,
                    userId: tutorUserId,
                    amount: refundAmt,
                    description: `Hoàn tiền 100% phí nhận lớp escrow MS:${classRequest.class_code || classRequest.request_id.slice(0, 8)} do Học viên từ chối nhận lớp`,
                    logTag: 'cancelStudentPayment',
                });
            }
            else if (tutorPayment) {
                await expireEscrowPaymentIfUnchanged(tutorPayment);
            }
            await prisma_1.prisma.classApplication.updateMany({
                where: { class_request_id: classRequest.request_id, status: 'APPROVED' },
                data: { status: 'EXPIRED' },
            });
            const updated = await prisma_1.prisma.classRequest.findUnique({
                where: { request_id: classRequest.request_id },
            });
            return res.json({
                message: 'Bạn đã từ chối nhận lớp và hủy bài đăng thành công.' + (tutorPayment?.status === 'PAID' ? ' Hệ thống đã hoàn 100% phí nhận lớp về ví Gia sư.' : ''),
                data: formatClassRequestResponse(updated),
            });
        }
        catch (error) {
            console.error('Error in cancelStudentPayment:', error);
            return res.status(500).json({ message: 'Lỗi khi từ chối thanh toán lớp học.', error: error.message });
        }
    },
    // 10. Xử lý Trễ hạn đóng tiền Escrow
    async handleEscrowExpiration(req, res) {
        try {
            const id = String(req.params.id || '').trim();
            const { fault_party } = req.body;
            const override = (fault_party === 'STUDENT' || fault_party === 'TUTOR') ? fault_party : undefined;
            const result = await resolveEscrowExpiration(id, override);
            if (!result) {
                return res.status(400).json({ message: 'Không thể xử lý trễ hạn (không tìm thấy lớp hoặc lớp không ở trạng thái WAITING_PAYMENT).' });
            }
            return res.json({ message: result.message, data: result.updated });
        }
        catch (error) {
            console.error('Error handling escrow expiration:', error);
            return res.status(500).json({ message: 'Lỗi khi xử lý trễ hạn đóng phí.', error: error.message });
        }
    },
    // 11. Học viên lấy danh sách các lớp của mình
    async getMyRequests(req, res) {
        try {
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập.' });
            }
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            let studentProfile = null;
            if (user.user_id && uuidRegex.test(String(user.user_id))) {
                studentProfile = await prisma_1.prisma.studentProfile.findUnique({
                    where: { user_id: user.user_id },
                });
            }
            const matchCriteria = [];
            if (user.email)
                matchCriteria.push({ email: { equals: user.email, mode: 'insensitive' } });
            if (studentProfile?.phone)
                matchCriteria.push({ phone: studentProfile.phone });
            if (studentProfile && matchCriteria.length > 0) {
                await prisma_1.prisma.classRequest.updateMany({
                    where: { student_id: null, OR: matchCriteria },
                    data: { student_id: studentProfile.student_id },
                });
            }
            const whereConditions = [];
            if (studentProfile)
                whereConditions.push({ student_id: studentProfile.student_id });
            if (user.email)
                whereConditions.push({ email: { equals: user.email, mode: 'insensitive' } });
            const requests = whereConditions.length > 0
                ? await prisma_1.prisma.classRequest.findMany({
                    where: { OR: whereConditions },
                    orderBy: { created_at: 'desc' },
                    include: {
                        subject: { select: { name: true } },
                        payments: true,
                        applications: { select: { applicant_phone: true, tutor: { select: { full_name: true, phone: true } } } },
                        _count: { select: { applications: true } },
                    },
                })
                : [];
            const offlineClasses = studentProfile
                ? await prisma_1.prisma.offlineClass.findMany({
                    where: { student_id: studentProfile.student_id },
                    orderBy: { created_at: 'desc' },
                    include: {
                        tutor: { select: { full_name: true, phone: true, avatar_url: true } },
                        payments: true,
                        refund_tickets: {
                            include: {
                                requester: {
                                    select: {
                                        user_id: true,
                                        email: true,
                                        role: true,
                                        student_profile: { select: { full_name: true, phone: true } },
                                        tutor_profile: { select: { full_name: true, phone: true, tutor_code: true } },
                                        admin_profile: { select: { full_name: true, phone: true } },
                                    },
                                },
                            },
                        },
                    },
                })
                : [];
            const studentTutorMap = await buildSelectedTutorMap(requests);
            const formattedRequests = requests.map((cls) => ({
                ...formatClassRequestResponse(cls, studentTutorMap),
                is_active_offline_class: false,
            }));
            const formattedOfflineClasses = offlineClasses.map((cls) => ({
                ...formatClassRequestResponse(cls),
                is_active_offline_class: true,
                tutor_name: cls.tutor?.full_name,
                tutor_phone: cls.tutor?.phone,
                payments: cls.payments,
                refund_tickets: cls.refund_tickets,
            }));
            return res.json({
                data: [...formattedRequests, ...formattedOfflineClasses],
            });
        }
        catch (error) {
            console.error('Error fetching my class requests:', error);
            return res.status(500).json({ message: 'Lỗi khi lấy danh sách lớp yêu cầu của học viên.', error: error.message });
        }
    },
    // 12. Học viên cập nhật yêu cầu (sửa thông tin / gửi lại sau khi bị Admin từ chối)
    async updateMyRequest(req, res) {
        try {
            const user = req.user;
            if (!user)
                return res.status(401).json({ message: 'Vui lòng đăng nhập.' });
            const id = String(req.params.id || '').trim();
            const { student_name, phone, email, address_detail, district, province, grade_level, grade_id: input_grade_id, subject_name, subject_id: input_subject_id, num_students, academic_level, sessions_per_week, study_time, tutor_requirement, selected_tutor_code, desired_price, class_salary, other_requirements, status, } = req.body;
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const existing = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid ? { OR: [{ request_id: id }, { class_code: id }] } : { class_code: id },
            });
            if (!existing)
                return res.status(404).json({ message: 'Không tìm thấy yêu cầu lớp học.' });
            // Kiểm tra quyền sở hữu đối với ClassRequest (student_id, email, phone, hoặc Admin)
            let studentProfile = null;
            if (user.user_id && uuidRegex.test(String(user.user_id))) {
                studentProfile = await prisma_1.prisma.studentProfile.findUnique({
                    where: { user_id: user.user_id },
                });
            }
            const userRole = String(user.role || '').toLowerCase();
            const isOwner = userRole === 'admin' ||
                (studentProfile && existing.student_id === studentProfile.student_id) ||
                (user.email && existing.email && String(existing.email).trim().toLowerCase() === String(user.email).trim().toLowerCase()) ||
                (studentProfile?.phone && existing.phone && String(studentProfile.phone).trim() === String(existing.phone).trim());
            if (!isOwner) {
                return res.status(403).json({ message: 'Bạn không có quyền chỉnh sửa yêu cầu lớp học này.' });
            }
            if (['ACTIVE', 'CANCELLED', 'EXPIRED'].includes(existing.status)) {
                return res.status(400).json({ message: 'Lớp học đã ở trạng thái kết thúc hoặc hủy, không thể chỉnh sửa.' });
            }
            if (existing.status === 'WAITING_PAYMENT' && status !== 'CANCELLED') {
                return res.status(400).json({ message: 'Lớp học đang chờ đóng phí escrow, không thể chỉnh sửa thông tin bài đăng lúc này.' });
            }
            // Tự động liên kết student_id nếu lớp chưa được gắn student_id
            if (studentProfile && !existing.student_id) {
                await prisma_1.prisma.classRequest.update({
                    where: { request_id: existing.request_id },
                    data: { student_id: studentProfile.student_id },
                });
            }
            const updateData = {};
            if (student_name !== undefined)
                updateData.student_name = String(student_name).trim();
            if (phone !== undefined)
                updateData.phone = String(phone).trim();
            if (email !== undefined)
                updateData.email = email ? String(email).trim() : null;
            if (address_detail !== undefined)
                updateData.address_detail = String(address_detail).trim();
            if (district !== undefined)
                updateData.district = district ? String(district).trim() : null;
            if (province !== undefined)
                updateData.province = province ? String(province).trim() : null;
            if (num_students !== undefined)
                updateData.num_students = Number(num_students) || 1;
            if (academic_level !== undefined)
                updateData.academic_level = academic_level ? String(academic_level).trim() : null;
            if (sessions_per_week !== undefined)
                updateData.sessions_per_week = Number(sessions_per_week) || 2;
            if (study_time !== undefined)
                updateData.study_time = study_time ? String(study_time).trim() : null;
            if (tutor_requirement !== undefined)
                updateData.tutor_requirement = tutor_requirement ? String(tutor_requirement).trim() : null;
            if (selected_tutor_code !== undefined)
                updateData.selected_tutor_code = selected_tutor_code ? String(selected_tutor_code).trim() : null;
            if (other_requirements !== undefined)
                updateData.other_requirements = other_requirements ? String(other_requirements).trim() : null;
            const priceInput = class_salary !== undefined ? class_salary : desired_price;
            if (priceInput !== undefined && priceInput !== null) {
                updateData.class_salary = typeof priceInput === 'number' ? priceInput : Number(String(priceInput || 0).replace(/[^0-9.]/g, '')) || 0;
            }
            const gEnum = mapToGradeLevel(grade_level || input_grade_id);
            if (gEnum)
                updateData.grade_level = gEnum;
            if (input_subject_id !== undefined) {
                updateData.subject_id = input_subject_id || null;
            }
            else if (subject_name) {
                const foundSub = await prisma_1.prisma.subject.findFirst({
                    where: { name: { equals: String(subject_name).trim(), mode: 'insensitive' } },
                });
                if (foundSub)
                    updateData.subject_id = foundSub.subject_id;
            }
            // Xử lý chuyển đổi trạng thái
            if (status === 'CANCELLED') {
                updateData.status = 'CANCELLED';
            }
            else if (existing.status === 'REJECTED') {
                updateData.status = 'PENDING_ADMIN';
                updateData.admin_note = 'Học viên đã cập nhật lại thông tin bài đăng và gửi lại cho Admin duyệt.';
            }
            else if (status && ['OPEN', 'PENDING_ADMIN'].includes(status)) {
                // Chỉ Admin được duyệt/mở bài đăng; học viên không được tự chuyển sang OPEN
                if (userRole !== 'admin') {
                    return res.status(403).json({ message: 'Chỉ Admin mới được thay đổi trạng thái duyệt của bài đăng.' });
                }
                updateData.status = status;
            }
            const updated = await prisma_1.prisma.classRequest.update({
                where: { request_id: existing.request_id },
                data: updateData,
                include: { subject: { select: { name: true } } },
            });
            return res.json({
                message: existing.status === 'REJECTED'
                    ? 'Đã cập nhật bài đăng và gửi lại cho Admin duyệt thành công!'
                    : 'Cập nhật thông tin lớp yêu cầu thành công!',
                data: formatClassRequestResponse(updated),
            });
        }
        catch (error) {
            console.error('Error updating my class request:', error);
            return res.status(500).json({ message: 'Lỗi khi cập nhật yêu cầu lớp học.', error: error.message });
        }
    },
    // 13. Gia sư lấy danh sách lớp liên quan
    async getTutorClasses(req, res) {
        try {
            const user = req.user;
            if (!user)
                return res.status(401).json({ message: 'Vui lòng đăng nhập tài khoản Gia sư.' });
            const tutorProfile = await prisma_1.prisma.tutorProfile.findUnique({
                where: { user_id: user.user_id },
            });
            if (!tutorProfile)
                return res.json({ data: [] });
            const tutorCode = tutorProfile.tutor_code ? String(tutorProfile.tutor_code).trim() : null;
            const tutorPhone = tutorProfile.phone ? String(tutorProfile.phone).trim() : null;
            const matchOrConditions = [
                { applications: { some: { tutor_id: tutorProfile.tutor_id } } },
            ];
            if (tutorCode)
                matchOrConditions.push({ selected_tutor_code: { equals: tutorCode, mode: 'insensitive' } });
            if (tutorPhone)
                matchOrConditions.push({ selected_tutor_code: { equals: tutorPhone, mode: 'insensitive' } });
            const [requests, offlineClasses] = await Promise.all([
                prisma_1.prisma.classRequest.findMany({
                    where: { OR: matchOrConditions },
                    orderBy: { created_at: 'desc' },
                    include: {
                        subject: { select: { name: true } },
                        payments: {
                            orderBy: { created_at: 'desc' },
                        },
                        applications: {
                            where: { tutor_id: tutorProfile.tutor_id },
                            orderBy: { updated_at: 'desc' },
                            select: { application_id: true, status: true, created_at: true, updated_at: true },
                        },
                        _count: { select: { applications: true } },
                    },
                }),
                prisma_1.prisma.offlineClass.findMany({
                    where: { tutor_id: tutorProfile.tutor_id },
                    orderBy: { created_at: 'desc' },
                    include: {
                        payments: true,
                        refund_tickets: {
                            include: {
                                requester: {
                                    select: {
                                        user_id: true,
                                        email: true,
                                        role: true,
                                        student_profile: { select: { full_name: true, phone: true } },
                                        tutor_profile: { select: { full_name: true, phone: true, tutor_code: true } },
                                        admin_profile: { select: { full_name: true, phone: true } },
                                    },
                                },
                            },
                        },
                    },
                }),
            ]);
            const policy = await (0, systemConfig_service_1.getPolicySettings)();
            const formattedRequests = requests.map((cls) => {
                const myApp = (0, offlineClassReapply_util_1.pickLatestTutorApplication)(cls.applications);
                const selCode = cls.selected_tutor_code ? String(cls.selected_tutor_code).trim().toLowerCase() : '';
                const isDirectedToMe = selCode !== '' && ((tutorCode && selCode.includes(tutorCode.toLowerCase())) ||
                    (tutorPhone && selCode.includes(tutorPhone.toLowerCase())));
                const payments = cls.payments || [];
                const isAssigned = cls.status === 'WAITING_PAYMENT' && (myApp?.status === 'APPROVED' || Boolean(isDirectedToMe));
                const myTutorPayment = (0, offlineClassReapply_util_1.pickEffectiveTutorEscrowPayment)(payments, user.user_id, isAssigned);
                const tutorPaymentStatus = myTutorPayment?.status || 'PENDING';
                const tutorSpecificPayments = payments.filter((p) => p.type === 'STUDENT_TUITION' || (p.type === 'TUTOR_PLACEMENT_FEE' && p.payer_user_id === user.user_id));
                return {
                    ...formatClassRequestResponse(cls),
                    is_active_offline_class: false,
                    is_directed_to_me: !!isDirectedToMe,
                    is_assigned_to_me: isAssigned,
                    my_application_status: myApp ? myApp.status : null,
                    tutor_payment_status: tutorPaymentStatus,
                    fee_amount: myTutorPayment ? Number(myTutorPayment.required_amount) : (0, systemConfig_service_1.computePercentAmount)(Number(cls.class_salary || 0), policy.commissionRatePercent),
                    payment_deadline: cls.payment_deadline ? (cls.payment_deadline instanceof Date ? cls.payment_deadline.toISOString() : cls.payment_deadline) : undefined,
                    payments: tutorSpecificPayments,
                };
            });
            const formattedOfflineClasses = offlineClasses.map((cls) => ({
                ...formatOfflineClassResponse(cls),
                is_active_offline_class: true,
                is_directed_to_me: true,
                is_assigned_to_me: true,
                payments: cls.payments,
                refund_tickets: cls.refund_tickets || [],
            }));
            return res.json({ data: [...formattedRequests, ...formattedOfflineClasses] });
        }
        catch (error) {
            console.error('Error fetching tutor classes:', error);
            return res.status(500).json({ message: 'Lỗi khi lấy danh sách lớp học của gia sư.', error: error.message });
        }
    },
    // 14. Admin Chỉnh sửa thông tin Lớp yêu cầu
    async adminUpdateClassRequest(req, res) {
        try {
            const id = String(req.params.id || '').trim();
            const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
            const isUuid = uuidRegex.test(id);
            const existingClass = await prisma_1.prisma.classRequest.findFirst({
                where: isUuid ? { OR: [{ request_id: id }, { class_code: id }] } : { class_code: id },
            });
            if (!existingClass)
                return res.status(404).json({ message: 'Không tìm thấy lớp học.' });
            const { student_name, phone, email, address_detail, district, province, grade_level, grade_id: input_grade_id, subject_name, subject_id: input_subject_id, num_students, academic_level, sessions_per_week, study_time, tutor_requirement, selected_tutor_code, desired_price, class_salary, other_requirements, status, } = req.body;
            const updateData = {};
            if (student_name !== undefined)
                updateData.student_name = student_name;
            if (phone !== undefined)
                updateData.phone = phone;
            if (email !== undefined)
                updateData.email = email || null;
            if (address_detail !== undefined)
                updateData.address_detail = address_detail;
            if (district !== undefined)
                updateData.district = district || null;
            if (province !== undefined)
                updateData.province = province || null;
            if (num_students !== undefined)
                updateData.num_students = Number(num_students) || 1;
            if (academic_level !== undefined)
                updateData.academic_level = academic_level || null;
            if (sessions_per_week !== undefined)
                updateData.sessions_per_week = Number(sessions_per_week) || 2;
            if (study_time !== undefined)
                updateData.study_time = study_time || null;
            if (tutor_requirement !== undefined)
                updateData.tutor_requirement = tutor_requirement || null;
            if (selected_tutor_code !== undefined)
                updateData.selected_tutor_code = selected_tutor_code || null;
            if (other_requirements !== undefined)
                updateData.other_requirements = other_requirements || null;
            const priceInput = class_salary !== undefined ? class_salary : desired_price;
            if (priceInput !== undefined && priceInput !== null) {
                updateData.class_salary = typeof priceInput === 'number' ? priceInput : Number(String(priceInput || 0).replace(/[^0-9.]/g, '')) || 0;
            }
            if (status !== undefined && status !== null) {
                updateData.status = status;
            }
            const gEnum = mapToGradeLevel(grade_level || input_grade_id);
            if (gEnum)
                updateData.grade_level = gEnum;
            if (input_subject_id !== undefined) {
                updateData.subject_id = input_subject_id || null;
            }
            else if (subject_name) {
                const foundSub = await prisma_1.prisma.subject.findFirst({
                    where: { name: { equals: String(subject_name).trim(), mode: 'insensitive' } },
                });
                if (foundSub)
                    updateData.subject_id = foundSub.subject_id;
            }
            const updatedClass = await prisma_1.prisma.classRequest.update({
                where: { request_id: existingClass.request_id },
                data: updateData,
                include: { subject: { select: { name: true } } },
            });
            return res.json({
                message: 'Cập nhật thông tin lớp học thành công.',
                data: formatClassRequestResponse(updatedClass),
            });
        }
        catch (error) {
            console.error('Error in adminUpdateClassRequest:', error);
            return res.status(500).json({ message: 'Lỗi khi cập nhật thông tin lớp phía Admin.', error: error.message });
        }
    },
};
