export interface AdminStatsQuery {
  year?: number;
  month?: number | null; // 1..12 hoặc null = cả năm
}

export interface RevenueBreakdown {
  gmv: number;
  netRevenue: number;
  courseCommission: number;
  offlineCommission: number;
  penaltyRevenue: number;
}

export interface MonthlyRevenuePoint {
  month: number;
  label: string;
  gmv: number;
  netRevenue: number;
  courseCommission: number;
  offlineCommission: number;
  penaltyRevenue: number;
  bookingsCount: number;
  offlineClassesCount: number;
}

export interface ChannelRevenueItem {
  channel: 'video' | 'online' | 'offline';
  label: string;
  gmv: number;
  platformRevenue: number;
  orderCount: number;
}

export interface PaymentGatewayStatItem {
  method: 'zalopay' | 'wallet';
  label: string;
  successCount: number;
  failedCount: number;
  pendingCount: number;
  successAmount: number;
  successRate: number;
}

export interface TutorEarningSummary {
  tutor_id: string;
  tutor_code: string | null;
  name: string;
  email: string;
  avatar_url: string | null;
  rating: number;
  experience_years: number;
  periodEarned: number;
  totalEarned: number;
  soldBookingsCount: number;
  offlineClassesCount: number;
  walletBalance: number;
  frozenBalance: number;
  totalWithdrawn: number;
}

export interface WalletLiabilitySummary {
  totalAvailableBalance: number;
  totalTutorBalance: number;
  totalStudentBalance: number;
  totalFrozenBalance: number;
  totalPaidOut: number;
}

export interface PendingActionsSummary {
  pendingTutors: number;
  pendingPayoutsCount: number;
  pendingPayoutsAmount: number;
  pendingVideoLessons: number;
  pendingClassRequests: number;
  pendingRefundTickets: number;
}

export interface AdminDashboardStatsResponse {
  // Core overview counts (backward compatible)
  totalStudents: number;
  totalTutors: number;
  totalCourses: number;
  totalRevenue: number; // All-time net platform revenue
  completionRate: number;
  bookingStats: {
    total: number;
    paid: number;
    confirmed: number;
    completed: number;
    cancelled: number;
    activeOfflineClasses: number;
    paidConversionRate: number;
  };
  topTutors: Array<{
    tutor_id: string;
    name: string;
    email: string;
    avatar_url: string | null;
    rating: number;
    experience_years: number;
  }>;

  // Upgraded Financial Analytics
  period: {
    year: number;
    month: number | null;
    availableYears: number[];
  };
  allTimeRevenue: RevenueBreakdown;
  selectedPeriodRevenue: RevenueBreakdown;
  previousPeriodRevenue: RevenueBreakdown;
  netRevenueGrowthPercent: number | null;
  gmvGrowthPercent: number | null;
  monthlySeries: MonthlyRevenuePoint[];
  revenueByChannel: ChannelRevenueItem[];
  paymentGateways: PaymentGatewayStatItem[];
  tutorEarnings: TutorEarningSummary[];
  walletLiability: WalletLiabilitySummary;
  pendingActions: PendingActionsSummary;
}
