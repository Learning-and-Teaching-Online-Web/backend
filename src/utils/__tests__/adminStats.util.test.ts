import { describe, expect, it } from 'vitest';
import {
  aggregateFinancialAnalytics,
  computeGrowthPercent,
  getPreviousPeriod,
  getVietnamYearMonth,
} from '../adminStats.util';

describe('adminStats.util — Thống kê tài chính Admin', () => {
  it('1. getVietnamYearMonth chuyển đúng tháng theo múi giờ UTC+7', () => {
    // 2026-11-30T18:00:00Z -> 2026-12-01T01:00:00+07:00
    expect(getVietnamYearMonth(new Date('2026-11-30T18:00:00.000Z'))).toEqual({
      year: 2026,
      month: 12,
    });
    expect(getVietnamYearMonth(new Date('2026-11-30T16:59:59.000Z'))).toEqual({
      year: 2026,
      month: 11,
    });
  });

  it('2. getPreviousPeriod & computeGrowthPercent xử lý đúng chuyển năm và mốc 0', () => {
    expect(getPreviousPeriod(2026, 12)).toEqual({ year: 2026, month: 11 });
    expect(getPreviousPeriod(2026, 1)).toEqual({ year: 2025, month: 12 });
    expect(getPreviousPeriod(2026, null)).toEqual({ year: 2025, month: null });

    expect(computeGrowthPercent(150, 100)).toBe(50);
    expect(computeGrowthPercent(80, 100)).toBe(-20);
    expect(computeGrowthPercent(200, 0)).toBe(100);
    expect(computeGrowthPercent(0, 0)).toBe(0);
  });

  it('3. aggregateFinancialAnalytics tách bạch GMV, doanh thu thực sàn, hoàn tiền/phạt và thu nhập gia sư', () => {
    const result = aggregateFinancialAnalytics({
      bookings: [
        // Tháng 12/2026: 1 khóa Video đã thanh toán 1.000.000 (phí sàn 100.000, gia sư 900.000)
        {
          booking_id: 'b1',
          status: 'confirmed',
          payment_status: 'paid',
          total_amount: 1_000_000,
          platform_fee: 100_000,
          created_at: new Date('2026-12-10T03:00:00.000Z'),
          course_type: 'video',
          tutor_id: 't1',
        },
        // Tháng 12/2026: 1 đơn bị hủy -> KHÔNG tính vào GMV hay doanh thu
        {
          booking_id: 'b2',
          status: 'cancelled',
          payment_status: 'unpaid',
          total_amount: 2_000_000,
          platform_fee: 0,
          created_at: new Date('2026-12-11T03:00:00.000Z'),
          course_type: 'online',
          tutor_id: 't1',
        },
        // Tháng 11/2026: 1 khóa Online đã thanh toán 500.000 (platform_fee=0 -> fallback 10% = 50.000)
        {
          booking_id: 'b3',
          status: 'completed',
          payment_status: 'paid',
          total_amount: 500_000,
          platform_fee: 0,
          created_at: new Date('2026-11-15T03:00:00.000Z'),
          course_type: 'online',
          tutor_id: 't2',
        },
      ],
      offlinePayments: [
        // Tháng 12/2026: Phí nhận lớp PAID -> doanh thu thực 700.000
        {
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'PAID',
          required_amount: 700_000,
          paid_amount: 700_000,
          penalty_amount: 0,
          refunded_amount: 0,
          paid_at: new Date('2026-12-12T03:00:00.000Z'),
          created_at: new Date('2026-12-12T03:00:00.000Z'),
        },
        // Tháng 12/2026: Học phí tháng đầu PAID -> đóng góp GMV 2.000.000, không tính vào doanh thu sàn
        {
          type: 'STUDENT_TUITION',
          status: 'PAID',
          required_amount: 2_000_000,
          paid_amount: 2_000_000,
          penalty_amount: 0,
          refunded_amount: 0,
          paid_at: new Date('2026-12-12T03:00:00.000Z'),
          created_at: new Date('2026-12-12T03:00:00.000Z'),
        },
        // Tháng 12/2026: Lớp hủy do lỗi gia sư (phạt 20% = 140.000, hoàn 560.000)
        {
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'PARTIALLY_REFUNDED',
          required_amount: 700_000,
          paid_amount: 700_000,
          penalty_amount: 140_000,
          refunded_amount: 560_000,
          paid_at: new Date('2026-12-13T03:00:00.000Z'),
          created_at: new Date('2026-12-13T03:00:00.000Z'),
        },
        // Tháng 12/2026: Lớp bị hoàn 100% -> 0 doanh thu
        {
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'REFUNDED',
          required_amount: 700_000,
          paid_amount: 700_000,
          penalty_amount: 0,
          refunded_amount: 700_000,
          paid_at: new Date('2026-12-14T03:00:00.000Z'),
          created_at: new Date('2026-12-14T03:00:00.000Z'),
        },
      ],
      transactions: [
        {
          amount: 1_000_000,
          payment_method: 'zalopay',
          status: 'success',
          created_at: new Date('2026-12-15T03:00:00.000Z'),
        },
        {
          amount: 200_000,
          payment_method: 'zalopay',
          status: 'failed',
          created_at: new Date('2026-12-15T04:00:00.000Z'),
        },
        {
          amount: 500_000,
          payment_method: 'wallet',
          status: 'success',
          created_at: new Date('2026-12-16T03:00:00.000Z'),
        },
        {
          amount: 300_000,
          payment_method: 'mock',
          status: 'success',
          created_at: new Date('2026-12-16T05:00:00.000Z'),
        },
      ],
      tutors: [
        {
          tutor_id: 't1',
          tutor_code: 'GS1001',
          name: 'Thầy A',
          email: 'a@example.com',
          avatar_url: null,
          rating: 5,
          experience_years: 4,
          walletBalance: 900_000,
          frozenBalance: 100_000,
          totalWithdrawn: 500_000,
          offlineClassesCount: 2,
        },
        {
          tutor_id: 't2',
          tutor_code: 'GS1002',
          name: 'Cô B',
          email: 'b@example.com',
          avatar_url: null,
          rating: 4.8,
          experience_years: 2,
          walletBalance: 450_000,
          frozenBalance: 0,
          totalWithdrawn: 0,
          offlineClassesCount: 0,
        },
      ],
      walletLiability: {
        totalAvailableBalance: 1_350_000,
        totalTutorBalance: 1_350_000,
        totalStudentBalance: 0,
        totalFrozenBalance: 100_000,
        totalPaidOut: 500_000,
      },
      selectedYear: 2026,
      selectedMonth: 12,
      fallbackPlatformFeePercent: 10,
    });

    // Tháng 12/2026:
    // courseCommission = 100.000
    // offlineCommission = 700.000
    // penaltyRevenue = 140.000
    // netRevenue = 940.000
    // gmv = 1.000.000 (video) + 700.000 (placement) + 2.000.000 (tuition) + 140.000 (penalty) = 3.840.000
    expect(result.selectedPeriodRevenue).toEqual({
      gmv: 3_840_000,
      netRevenue: 940_000,
      courseCommission: 100_000,
      offlineCommission: 700_000,
      penaltyRevenue: 140_000,
    });

    // Tháng 11/2026: 1 khóa 500.000 -> netRevenue 50.000
    expect(result.previousPeriodRevenue.netRevenue).toBe(50_000);
    expect(result.netRevenueGrowthPercent).toBe(1780);

    // Toàn thời gian: 940.000 + 50.000 = 990.000
    expect(result.allTimeRevenue.netRevenue).toBe(990_000);

    // Cổng ZaloPay: 1 thành công (1.000.000), 1 thất bại -> tỷ lệ 50%
    expect(result.paymentGateways).toHaveLength(2);
    const zaloGateway = result.paymentGateways.find((g) => g.method === 'zalopay');
    expect(zaloGateway).toMatchObject({
      successCount: 1,
      failedCount: 1,
      successAmount: 1_000_000,
      successRate: 50,
    });
    // Ví nội bộ: gộp cả giao dịch wallet (500.000) và mock cũ (300.000) = 800.000
    const walletGateway = result.paymentGateways.find((g) => g.method === 'wallet');
    expect(walletGateway).toMatchObject({
      label: 'Ví nội bộ',
      successCount: 2,
      failedCount: 0,
      successAmount: 800_000,
      successRate: 100,
    });

    // Gia sư A đứng đầu tháng 12 với periodEarned = 900.000
    expect(result.tutorEarnings[0]).toMatchObject({
      tutor_id: 't1',
      periodEarned: 900_000,
      totalEarned: 900_000,
      soldBookingsCount: 1,
      walletBalance: 900_000,
      frozenBalance: 100_000,
      totalWithdrawn: 500_000,
    });
  });

  it('4. Học phí tháng đầu đã chốt hoàn 85% khi lớp ACTIVE -> 15% tính vào hoa hồng Offline; lớp CANCELLED vẫn là tiền phạt', () => {
    const base = {
      required_amount: 2_000_000,
      paid_amount: 2_000_000,
      paid_at: new Date('2026-12-12T03:00:00.000Z'),
      created_at: new Date('2026-12-12T03:00:00.000Z'),
    };
    const result = aggregateFinancialAnalytics({
      bookings: [],
      offlinePayments: [
        // Hết thời hạn bảo hộ: hoàn 1.700.000, giữ 300.000 làm hoa hồng
        {
          ...base,
          type: 'STUDENT_TUITION',
          status: 'PARTIALLY_REFUNDED',
          penalty_amount: 0,
          refunded_amount: 1_700_000,
          class_status: 'ACTIVE',
        },
        // Lớp hủy do lỗi học viên: phạt 20% = 400.000
        {
          ...base,
          type: 'STUDENT_TUITION',
          status: 'PARTIALLY_REFUNDED',
          penalty_amount: 400_000,
          refunded_amount: 1_600_000,
          class_status: 'CANCELLED',
        },
      ],
      transactions: [],
      tutors: [],
      walletLiability: {
        totalAvailableBalance: 0,
        totalTutorBalance: 0,
        totalStudentBalance: 0,
        totalFrozenBalance: 0,
        totalPaidOut: 0,
      },
      selectedYear: 2026,
      selectedMonth: 12,
      fallbackPlatformFeePercent: 10,
    });

    expect(result.selectedPeriodRevenue).toEqual({
      gmv: 700_000,
      netRevenue: 700_000,
      courseCommission: 0,
      offlineCommission: 300_000,
      penaltyRevenue: 400_000,
    });
  });
});
