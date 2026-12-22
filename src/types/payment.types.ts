export type ZaloPayOrderPurpose = 'wallet_deposit' | 'course_booking';

export type PaymentOrderStatus = 'pending' | 'success' | 'failed';

export interface CreateZaloPayOrderInput {
  purpose: ZaloPayOrderPurpose;
  amount?: number;
  bookingId?: string;
}

export interface ZaloPayItemPayload {
  itemid: string;
  itemname: string;
  itemprice: number;
  itemquantity: number;
}

export interface ZaloPayEmbedDataPayload {
  redirecturl: string;
  purpose: ZaloPayOrderPurpose;
  userId: string;
  transactionId: string;
  bookingId?: string;
  courseId?: string;
  userRole?: string;
}

export interface ZaloPayCreateOrderRequest {
  app_id: number;
  app_user: string;
  app_time: number;
  amount: number;
  app_trans_id: string;
  embed_data: string;
  item: string;
  description: string;
  bank_code: string;
  callback_url?: string;
  mac: string;
}

export interface ZaloPayCreateOrderApiResponse {
  return_code: number;
  return_message: string;
  sub_return_code?: number;
  sub_return_message?: string;
  zp_trans_token?: string;
  order_url?: string;
  order_token?: string;
  qr_code?: string;
}

export interface ZaloPayQueryOrderApiResponse {
  return_code: number;
  return_message: string;
  sub_return_code?: number;
  sub_return_message?: string;
  is_processing?: boolean;
  amount?: number;
  zp_trans_id?: number | string;
  discount_amount?: number;
}

export interface ZaloPayCallbackRequestBody {
  data: string;
  mac: string;
  type?: number;
}

export interface ZaloPayCallbackData {
  app_id: number;
  app_trans_id: string;
  app_time: number;
  app_user: string;
  amount: number;
  embed_data: string;
  item: string;
  zp_trans_id: number | string;
  server_time: number;
  channel: number;
  merchant_user_id?: string;
  user_fee_amount?: number;
  discount_amount?: number;
}

export interface ZaloPayCallbackResponse {
  return_code: number;
  return_message: string;
}

export interface PaymentGatewayConfig {
  zalopayEnabled: boolean;
  mockDepositEnabled: boolean;
  minAmount: number;
  maxAmount: number;
}

export interface CreatePaymentOrderResult {
  transactionId: string;
  appTransId: string;
  orderUrl: string;
  zpTransToken: string | null;
  qrCode: string | null;
  amount: number;
  purpose: ZaloPayOrderPurpose;
  bookingId: string | null;
  courseId: string | null;
}

export interface VerifyPaymentResult {
  status: PaymentOrderStatus;
  transactionId: string;
  appTransId: string;
  zpTransId: string | null;
  amount: number;
  purpose: ZaloPayOrderPurpose;
  bookingId: string | null;
  courseId: string | null;
  walletBalance: number | null;
  message: string;
  alreadyProcessed: boolean;
}

export interface TransactionMetadataSnapshot {
  purpose: ZaloPayOrderPurpose;
  userRole?: string;
  bookingId?: string | null;
  courseId?: string | null;
  courseTitle?: string | null;
  createResponse?: ZaloPayCreateOrderApiResponse;
  callbackData?: ZaloPayCallbackData;
  queryResponse?: ZaloPayQueryOrderApiResponse;
  autoRefundedToWallet?: boolean;
}
