import { Request, Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { PaymentError, paymentService } from '../services/payment.service';
import type {
  CreateZaloPayOrderInput,
  ZaloPayCallbackRequestBody,
} from '../types/payment.types';

function extractAuthUser(req: AuthenticatedRequest): { userId: string; role: string } | null {
  const userId = (req.user?.id || req.user?.user_id || req.user?.userId) as string | undefined;
  const role = (req.user?.role || req.user?.user_metadata?.role || '') as string;
  if (!userId) return null;
  return { userId, role };
}

function handleError(res: Response, error: unknown, fallbackMessage: string): void {
  if (error instanceof PaymentError) {
    res.status(error.statusCode).json({ success: false, error: error.message });
    return;
  }
  const message = error instanceof Error ? error.message : fallbackMessage;
  res.status(500).json({ success: false, error: message });
}

export const paymentController = {
  getConfig(_req: Request, res: Response): void {
    const data = paymentService.getPaymentConfig();
    res.status(200).json({ success: true, data });
  },

  async createZaloPayOrder(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const authUser = extractAuthUser(req);
      if (!authUser) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const body = (req.body || {}) as Partial<CreateZaloPayOrderInput>;
      const input: CreateZaloPayOrderInput = {
        purpose: body.purpose as CreateZaloPayOrderInput['purpose'],
        amount: body.amount !== undefined ? Number(body.amount) : undefined,
        bookingId: typeof body.bookingId === 'string' ? body.bookingId : undefined,
      };

      const data = await paymentService.createZaloPayOrder(authUser.userId, authUser.role, input);
      res.status(201).json({
        success: true,
        message: 'Khởi tạo đơn thanh toán ZaloPay thành công',
        data,
      });
    } catch (error: unknown) {
      console.error('Error in createZaloPayOrder controller:', error);
      handleError(res, error, 'Lỗi khi khởi tạo giao dịch ZaloPay');
    }
  },

  async handleZaloPayCallback(req: Request, res: Response): Promise<void> {
    try {
      const payload = (req.body || {}) as ZaloPayCallbackRequestBody;
      const result = await paymentService.handleZaloPayCallback(payload);
      // ZaloPay yêu cầu HTTP 200 kèm return_code (-1 / 0 / 1)
      res.status(200).json(result);
    } catch (error: unknown) {
      console.error('Error in handleZaloPayCallback controller:', error);
      res.status(200).json({
        return_code: 0,
        return_message: error instanceof Error ? error.message : 'callback processing error',
      });
    }
  },

  async verifyZaloPayOrder(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const authUser = extractAuthUser(req);
      if (!authUser) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const body = (req.body || {}) as { app_trans_id?: string; appTransId?: string };
      const appTransId = String(body.app_trans_id || body.appTransId || '').trim();

      if (!appTransId) {
        res.status(400).json({ success: false, error: 'Thiếu mã giao dịch app_trans_id' });
        return;
      }

      const data = await paymentService.verifyAndSyncZaloPayOrder(authUser.userId, appTransId);
      res.status(200).json({
        success: true,
        message: data.message,
        data,
      });
    } catch (error: unknown) {
      console.error('Error in verifyZaloPayOrder controller:', error);
      handleError(res, error, 'Lỗi khi xác minh trạng thái giao dịch ZaloPay');
    }
  },
};
