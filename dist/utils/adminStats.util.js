"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getVietnamYearMonth = getVietnamYearMonth;
exports.getPreviousPeriod = getPreviousPeriod;
exports.computeGrowthPercent = computeGrowthPercent;
exports.isPaidBooking = isPaidBooking;
exports.resolveBookingPlatformFee = resolveBookingPlatformFee;
exports.aggregateFinancialAnalytics = aggregateFinancialAnalytics;
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
function getVietnamYearMonth(date) {
    const vn = new Date(date.getTime() + VIETNAM_OFFSET_MS);
    return {
        year: vn.getUTCFullYear(),
        month: vn.getUTCMonth() + 1,
    };
}
function getPreviousPeriod(year, month) {
    if (month === null) {
        return { year: year - 1, month: null };
    }
    if (month === 1) {
        return { year: year - 1, month: 12 };
    }
    return { year, month: month - 1 };
}
function computeGrowthPercent(current, previous) {
    if (previous <= 0) {
        if (current <= 0)
            return 0;
        return 100;
    }
    return Math.round(((current - previous) / previous) * 1000) / 10;
}
function isInPeriod(date, year, month) {
    const ym = getVietnamYearMonth(date);
    if (ym.year !== year)
        return false;
    if (month !== null && ym.month !== month)
        return false;
    return true;
}
function isPaidBooking(booking) {
    if (booking.status === 'cancelled' || booking.status === 'refunded')
        return false;
    return (booking.payment_status === 'paid' ||
        booking.status === 'confirmed' ||
        booking.status === 'completed');
}
function resolveBookingPlatformFee(booking, fallbackFeePercent) {
    if (booking.platform_fee > 0) {
        return booking.platform_fee;
    }
    return Math.round((booking.total_amount * fallbackFeePercent) / 100);
}
function createEmptyRevenue() {
    return {
        gmv: 0,
        netRevenue: 0,
        courseCommission: 0,
        offlineCommission: 0,
        penaltyRevenue: 0,
    };
}
function aggregateFinancialAnalytics(params) {
    const { bookings, offlinePayments, transactions, tutors, selectedYear, selectedMonth, fallbackPlatformFeePercent, } = params;
    const prevPeriod = getPreviousPeriod(selectedYear, selectedMonth);
    const yearsSet = new Set([selectedYear]);
    const allTimeRevenue = createEmptyRevenue();
    const selectedPeriodRevenue = createEmptyRevenue();
    const previousPeriodRevenue = createEmptyRevenue();
    const monthlySeries = Array.from({ length: 12 }, (_, idx) => ({
        month: idx + 1,
        label: `T${idx + 1}`,
        gmv: 0,
        netRevenue: 0,
        courseCommission: 0,
        offlineCommission: 0,
        penaltyRevenue: 0,
        bookingsCount: 0,
        offlineClassesCount: 0,
    }));
    const channelMap = {
        video: { channel: 'video', label: 'Khóa học Video', gmv: 0, platformRevenue: 0, orderCount: 0 },
        online: { channel: 'online', label: 'Lớp Online Live', gmv: 0, platformRevenue: 0, orderCount: 0 },
        offline: { channel: 'offline', label: 'Gia sư Offline', gmv: 0, platformRevenue: 0, orderCount: 0 },
    };
    const tutorAllTimeEarned = new Map();
    const tutorPeriodEarned = new Map();
    const tutorSoldCount = new Map();
    // 1. Aggregate Paid Bookings (Online + Video courses)
    for (const booking of bookings) {
        if (!isPaidBooking(booking))
            continue;
        const ym = getVietnamYearMonth(booking.created_at);
        yearsSet.add(ym.year);
        const gmv = booking.total_amount;
        const fee = resolveBookingPlatformFee(booking, fallbackPlatformFeePercent);
        const tutorShare = Math.max(0, gmv - fee);
        allTimeRevenue.gmv += gmv;
        allTimeRevenue.courseCommission += fee;
        allTimeRevenue.netRevenue += fee;
        tutorAllTimeEarned.set(booking.tutor_id, (tutorAllTimeEarned.get(booking.tutor_id) || 0) + tutorShare);
        tutorSoldCount.set(booking.tutor_id, (tutorSoldCount.get(booking.tutor_id) || 0) + 1);
        if (ym.year === selectedYear) {
            const mPoint = monthlySeries[ym.month - 1];
            mPoint.gmv += gmv;
            mPoint.courseCommission += fee;
            mPoint.netRevenue += fee;
            mPoint.bookingsCount += 1;
        }
        if (isInPeriod(booking.created_at, selectedYear, selectedMonth)) {
            selectedPeriodRevenue.gmv += gmv;
            selectedPeriodRevenue.courseCommission += fee;
            selectedPeriodRevenue.netRevenue += fee;
            tutorPeriodEarned.set(booking.tutor_id, (tutorPeriodEarned.get(booking.tutor_id) || 0) + tutorShare);
            const channelKey = booking.course_type === 'video' ? 'video' : 'online';
            channelMap[channelKey].gmv += gmv;
            channelMap[channelKey].platformRevenue += fee;
            channelMap[channelKey].orderCount += 1;
        }
        if (isInPeriod(booking.created_at, prevPeriod.year, prevPeriod.month)) {
            previousPeriodRevenue.gmv += gmv;
            previousPeriodRevenue.courseCommission += fee;
            previousPeriodRevenue.netRevenue += fee;
        }
    }
    // 2. Aggregate Offline Class Escrow Payments
    for (const payment of offlinePayments) {
        if (payment.status === 'PENDING' || payment.status === 'EXPIRED')
            continue;
        const effectiveDate = payment.paid_at || payment.created_at;
        const ym = getVietnamYearMonth(effectiveDate);
        yearsSet.add(ym.year);
        const paidAmount = payment.paid_amount ?? payment.required_amount;
        const refundedAmount = payment.refunded_amount ?? 0;
        let gmvContribution = 0;
        let offlineCommissionContribution = 0;
        let penaltyContribution = 0;
        let isActiveOfflineClassCount = false;
        if (payment.type === 'TUTOR_PLACEMENT_FEE') {
            if (payment.status === 'PAID') {
                offlineCommissionContribution = paidAmount;
                gmvContribution = paidAmount;
                isActiveOfflineClassCount = true;
            }
            else if (payment.status === 'PARTIALLY_REFUNDED') {
                const kept = payment.penalty_amount ?? Math.max(0, paidAmount - refundedAmount);
                penaltyContribution = Math.max(0, kept);
                gmvContribution = penaltyContribution;
            }
        }
        else if (payment.type === 'STUDENT_TUITION') {
            if (payment.status === 'PAID') {
                gmvContribution = paidAmount;
            }
            else if (payment.status === 'PARTIALLY_REFUNDED' && payment.class_status === 'ACTIVE') {
                // Hết thời hạn bảo hộ, lớp vẫn học: phần giữ lại là hoa hồng nền tảng thu từ học viên.
                offlineCommissionContribution = Math.max(0, paidAmount - refundedAmount);
                gmvContribution = offlineCommissionContribution;
            }
            else if (payment.status === 'PARTIALLY_REFUNDED') {
                const kept = payment.penalty_amount ?? Math.max(0, paidAmount - refundedAmount);
                penaltyContribution = Math.max(0, kept);
                gmvContribution = penaltyContribution;
            }
        }
        const netContribution = offlineCommissionContribution + penaltyContribution;
        allTimeRevenue.gmv += gmvContribution;
        allTimeRevenue.offlineCommission += offlineCommissionContribution;
        allTimeRevenue.penaltyRevenue += penaltyContribution;
        allTimeRevenue.netRevenue += netContribution;
        if (ym.year === selectedYear) {
            const mPoint = monthlySeries[ym.month - 1];
            mPoint.gmv += gmvContribution;
            mPoint.offlineCommission += offlineCommissionContribution;
            mPoint.penaltyRevenue += penaltyContribution;
            mPoint.netRevenue += netContribution;
            if (isActiveOfflineClassCount) {
                mPoint.offlineClassesCount += 1;
            }
        }
        if (isInPeriod(effectiveDate, selectedYear, selectedMonth)) {
            selectedPeriodRevenue.gmv += gmvContribution;
            selectedPeriodRevenue.offlineCommission += offlineCommissionContribution;
            selectedPeriodRevenue.penaltyRevenue += penaltyContribution;
            selectedPeriodRevenue.netRevenue += netContribution;
            channelMap.offline.gmv += gmvContribution;
            channelMap.offline.platformRevenue += netContribution;
            if (isActiveOfflineClassCount) {
                channelMap.offline.orderCount += 1;
            }
        }
        if (isInPeriod(effectiveDate, prevPeriod.year, prevPeriod.month)) {
            previousPeriodRevenue.gmv += gmvContribution;
            previousPeriodRevenue.offlineCommission += offlineCommissionContribution;
            previousPeriodRevenue.penaltyRevenue += penaltyContribution;
            previousPeriodRevenue.netRevenue += netContribution;
        }
    }
    // 3. Payment Gateway Stats (for selected period — gộp các giao dịch mock cũ vào Ví nội bộ)
    const gatewayBuckets = {
        zalopay: {
            method: 'zalopay',
            label: 'Cổng ZaloPay',
            successCount: 0,
            failedCount: 0,
            pendingCount: 0,
            successAmount: 0,
            successRate: 0,
        },
        wallet: {
            method: 'wallet',
            label: 'Ví nội bộ',
            successCount: 0,
            failedCount: 0,
            pendingCount: 0,
            successAmount: 0,
            successRate: 0,
        },
    };
    for (const tx of transactions) {
        const ym = getVietnamYearMonth(tx.created_at);
        yearsSet.add(ym.year);
        if (!isInPeriod(tx.created_at, selectedYear, selectedMonth))
            continue;
        const bucket = tx.payment_method === 'zalopay' ? gatewayBuckets.zalopay : gatewayBuckets.wallet;
        if (tx.status === 'success' || tx.status === 'refunded') {
            bucket.successCount += 1;
            bucket.successAmount += tx.amount;
        }
        else if (tx.status === 'failed') {
            bucket.failedCount += 1;
        }
        else {
            bucket.pendingCount += 1;
        }
    }
    const paymentGateways = ['zalopay', 'wallet'].map((key) => {
        const item = gatewayBuckets[key];
        const finalized = item.successCount + item.failedCount;
        item.successRate = finalized > 0 ? Math.round((item.successCount / finalized) * 1000) / 10 : 0;
        return item;
    });
    // 4. Tutor Earnings & Wallet Liability
    const tutorEarnings = tutors
        .map((t) => ({
        tutor_id: t.tutor_id,
        tutor_code: t.tutor_code,
        name: t.name,
        email: t.email,
        avatar_url: t.avatar_url,
        rating: t.rating,
        experience_years: t.experience_years,
        periodEarned: tutorPeriodEarned.get(t.tutor_id) || 0,
        totalEarned: tutorAllTimeEarned.get(t.tutor_id) || 0,
        soldBookingsCount: tutorSoldCount.get(t.tutor_id) || 0,
        offlineClassesCount: t.offlineClassesCount,
        walletBalance: t.walletBalance,
        frozenBalance: t.frozenBalance,
        totalWithdrawn: t.totalWithdrawn,
    }))
        .sort((a, b) => {
        if (b.periodEarned !== a.periodEarned)
            return b.periodEarned - a.periodEarned;
        if (b.totalEarned !== a.totalEarned)
            return b.totalEarned - a.totalEarned;
        if (b.walletBalance !== a.walletBalance)
            return b.walletBalance - a.walletBalance;
        return b.rating - a.rating;
    });
    const availableYears = Array.from(yearsSet).sort((a, b) => b - a);
    return {
        availableYears,
        allTimeRevenue,
        selectedPeriodRevenue,
        previousPeriodRevenue,
        netRevenueGrowthPercent: computeGrowthPercent(selectedPeriodRevenue.netRevenue, previousPeriodRevenue.netRevenue),
        gmvGrowthPercent: computeGrowthPercent(selectedPeriodRevenue.gmv, previousPeriodRevenue.gmv),
        monthlySeries,
        revenueByChannel: [channelMap.video, channelMap.online, channelMap.offline],
        paymentGateways,
        tutorEarnings,
    };
}
