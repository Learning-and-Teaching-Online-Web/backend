import { describe, expect, it } from 'vitest';
import {
  getDirectionForCategory,
  inferLegacyTransactionCategory,
  resolveTransactionLabel,
} from '../transactionLabel.util';

describe('transactionLabel.util', () => {
  it('ưu tiên trả về category và direction đã lưu sẵn trong DB', () => {
    expect(
      resolveTransactionLabel({
        category: 'course_earning',
        direction: 'credit',
        description: 'Bất kỳ nội dung gì có chữ khấu trừ hay hoàn tiền',
      })
    ).toEqual({
      category: 'course_earning',
      direction: 'credit',
    });
  });

  it('phân loại chính xác thu nhập khóa học của gia sư dù có "(đã khấu trừ X% phí nền tảng)"', () => {
    expect(
      resolveTransactionLabel({
        description: 'Nhận học phí khóa học: Toán 12 (đã khấu trừ 20% phí nền tảng)',
        booking_id: 'bk-1',
        userRole: 'tutor',
        payment_method: 'wallet',
        status: 'success',
      })
    ).toEqual({
      category: 'course_earning',
      direction: 'credit',
    });
  });

  it('phân loại chính xác khoản thu hồi từ ví gia sư dù có "(hoàn cho học viên)" ở cuối câu', () => {
    expect(
      resolveTransactionLabel({
        description: 'Thu hồi tiền khóa học: Toán 12 (hoàn cho học viên)',
        booking_id: 'bk-1',
        userRole: 'tutor',
        payment_method: 'wallet',
        status: 'success',
      })
    ).toEqual({
      category: 'clawback',
      direction: 'debit',
    });
  });

  it('không bị đánh lừa khi tên khóa học chứa từ khóa "Hoàn tiền" hay "Khấu trừ"', () => {
    expect(
      resolveTransactionLabel({
        description: 'Thanh toán học phí khóa học: Kế toán: Khấu trừ & Hoàn tiền thuế VAT',
        booking_id: 'bk-2',
        userRole: 'student',
        payment_method: 'wallet',
        status: 'success',
      })
    ).toEqual({
      category: 'course_payment',
      direction: 'debit',
    });
  });

  it('nhận diện đầy đủ các giao dịch Offline Escrow (học phí tháng đầu, phí nhận lớp và hoàn tiền)', () => {
    expect(
      resolveTransactionLabel({
        description: 'Học phí tháng đầu escrow MS:89513 — Toán',
        userRole: 'student',
        payment_method: 'wallet',
        status: 'success',
      })
    ).toEqual({
      category: 'offline_tuition',
      direction: 'debit',
    });

    expect(
      resolveTransactionLabel({
        description: 'Phí nhận lớp escrow MS:89513 — Toán',
        offlinePaymentType: 'TUTOR_PLACEMENT_FEE',
        userRole: 'tutor',
        payment_method: 'wallet',
        status: 'success',
      })
    ).toEqual({
      category: 'offline_fee',
      direction: 'debit',
    });

    expect(
      resolveTransactionLabel({
        description: 'Hoàn phí nhận lớp Offline (Mã lớp gốc: 83505) - Lý do: Lỗi từ phía Học viên',
        status: 'refunded',
        userRole: 'tutor',
      })
    ).toEqual({
      category: 'refund',
      direction: 'credit',
    });

    expect(
      resolveTransactionLabel({
        description: 'Hoàn tiền 100% phí nhận lớp escrow MS:89513 do Học viên trễ hạn nộp học phí',
        status: 'success',
        userRole: 'tutor',
      })
    ).toEqual({
      category: 'refund',
      direction: 'credit',
    });
  });

  it('suy luận đúng giao dịch thiếu description dựa trên booking_id, role và metadata ZaloPay', () => {
    expect(
      inferLegacyTransactionCategory({
        description: null,
        booking_id: 'bk-99',
        userRole: 'tutor',
        payment_method: 'wallet',
      })
    ).toBe('course_earning');

    expect(
      inferLegacyTransactionCategory({
        description: null,
        zalopayCallbackData: { purpose: 'course_booking' },
        payment_method: 'zalopay',
      })
    ).toBe('course_payment');

    expect(
      inferLegacyTransactionCategory({
        description: 'Nạp tiền giả lập vào ví học viên',
        payment_method: 'mock',
      })
    ).toBe('wallet_deposit');

    expect(getDirectionForCategory('withdrawal')).toBe('debit');
  });
});

