"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.paymentController = void 0;
const payment_service_1 = require("../services/payment.service");
function extractAuthUser(req) {
    const userId = (req.user?.id || req.user?.user_id || req.user?.userId);
    const role = (req.user?.role || req.user?.user_metadata?.role || '');
    if (!userId)
        return null;
    return { userId, role };
}
function handleError(res, error, fallbackMessage) {
    if (error instanceof payment_service_1.PaymentError) {
        res.status(error.statusCode).json({ success: false, error: error.message });
        return;
    }
    const message = error instanceof Error ? error.message : fallbackMessage;
    res.status(500).json({ success: false, error: message });
}
exports.paymentController = {
    getConfig(_req, res) {
        const data = payment_service_1.paymentService.getPaymentConfig();
        res.status(200).json({ success: true, data });
    },
    async createZaloPayOrder(req, res) {
        try {
            const authUser = extractAuthUser(req);
            if (!authUser) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const body = (req.body || {});
            const input = {
                purpose: body.purpose,
                amount: body.amount !== undefined ? Number(body.amount) : undefined,
                bookingId: typeof body.bookingId === 'string' ? body.bookingId : undefined,
            };
            const data = await payment_service_1.paymentService.createZaloPayOrder(authUser.userId, authUser.role, input);
            res.status(201).json({
                success: true,
                message: 'Khởi tạo đơn thanh toán ZaloPay thành công',
                data,
            });
        }
        catch (error) {
            console.error('Error in createZaloPayOrder controller:', error);
            handleError(res, error, 'Lỗi khi khởi tạo giao dịch ZaloPay');
        }
    },
    async handleZaloPayCallback(req, res) {
        try {
            const payload = (req.body || {});
            const result = await payment_service_1.paymentService.handleZaloPayCallback(payload);
            // ZaloPay yêu cầu HTTP 200 kèm return_code (-1 / 0 / 1)
            res.status(200).json(result);
        }
        catch (error) {
            console.error('Error in handleZaloPayCallback controller:', error);
            res.status(200).json({
                return_code: 0,
                return_message: error instanceof Error ? error.message : 'callback processing error',
            });
        }
    },
    async verifyZaloPayOrder(req, res) {
        try {
            const authUser = extractAuthUser(req);
            if (!authUser) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const body = (req.body || {});
            const appTransId = String(body.app_trans_id || body.appTransId || '').trim();
            if (!appTransId) {
                res.status(400).json({ success: false, error: 'Thiếu mã giao dịch app_trans_id' });
                return;
            }
            const data = await payment_service_1.paymentService.verifyAndSyncZaloPayOrder(authUser.userId, appTransId);
            res.status(200).json({
                success: true,
                message: data.message,
                data,
            });
        }
        catch (error) {
            console.error('Error in verifyZaloPayOrder controller:', error);
            handleError(res, error, 'Lỗi khi xác minh trạng thái giao dịch ZaloPay');
        }
    },
};
