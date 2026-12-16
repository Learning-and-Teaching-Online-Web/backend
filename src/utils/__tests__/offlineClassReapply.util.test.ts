import { describe, expect, it } from 'vitest';
import {
  classifyExistingTutorApplication,
  isActiveClassApplicationStatus,
  isReapplicableClassApplicationStatus,
  pickEffectiveTutorEscrowPayment,
  pickLatestTutorApplication,
  validateEscrowPaymentEligibility,
  type EscrowPaymentSnapshot,
  type TutorApplicationSnapshot,
} from '../offlineClassReapply.util';

describe('offlineClassReapply.util', () => {
  describe('status predicates', () => {
    it('identifies active vs reapplicable application statuses accurately', () => {
      expect(isActiveClassApplicationStatus('PENDING')).toBe(true);
      expect(isActiveClassApplicationStatus('APPROVED')).toBe(true);
      expect(isActiveClassApplicationStatus('APPROVED_WAITING_FEE')).toBe(true);
      expect(isActiveClassApplicationStatus('EXPIRED')).toBe(false);
      expect(isActiveClassApplicationStatus('CANCELLED')).toBe(false);
      expect(isActiveClassApplicationStatus('REJECTED')).toBe(false);

      expect(isReapplicableClassApplicationStatus('EXPIRED')).toBe(true);
      expect(isReapplicableClassApplicationStatus('CANCELLED')).toBe(true);
      expect(isReapplicableClassApplicationStatus('REJECTED')).toBe(true);
      expect(isReapplicableClassApplicationStatus('PENDING')).toBe(false);
    });
  });

  describe('classifyExistingTutorApplication', () => {
    it('returns create_new when tutor has no prior application on the class', () => {
      expect(classifyExistingTutorApplication([])).toEqual({
        action: 'create_new',
        application: null,
      });
    });

    it('returns reactivate when designated tutor previously timed out (EXPIRED) and re-applies on OPEN class', () => {
      const expiredApp: TutorApplicationSnapshot = {
        application_id: 'app-gs7536-round1',
        status: 'EXPIRED',
        created_at: '2026-12-15T10:00:00.000Z',
        updated_at: '2026-12-15T10:01:00.000Z',
      };

      const decision = classifyExistingTutorApplication([expiredApp]);
      expect(decision).toEqual({
        action: 'reactivate',
        application: expiredApp,
      });
    });

    it('returns reactivate with latest record when tutor had CANCELLED or REJECTED applications', () => {
      const olderRejected: TutorApplicationSnapshot = {
        application_id: 'app-old',
        status: 'REJECTED',
        created_at: '2026-12-14T08:00:00.000Z',
      };
      const newerCancelled: TutorApplicationSnapshot = {
        application_id: 'app-new',
        status: 'CANCELLED',
        created_at: '2026-12-15T08:00:00.000Z',
      };

      const decision = classifyExistingTutorApplication([olderRejected, newerCancelled]);
      expect(decision.action).toBe('reactivate');
      expect(decision.application?.application_id).toBe('app-new');
    });

    it('returns block_active when tutor already has a PENDING or APPROVED application', () => {
      const expiredApp: TutorApplicationSnapshot = {
        application_id: 'app-1',
        status: 'EXPIRED',
        created_at: '2026-12-14T10:00:00.000Z',
      };
      const pendingApp: TutorApplicationSnapshot = {
        application_id: 'app-2',
        status: 'PENDING',
        created_at: '2026-12-15T10:00:00.000Z',
      };

      const decision = classifyExistingTutorApplication([expiredApp, pendingApp]);
      expect(decision).toEqual({
        action: 'block_active',
        application: pendingApp,
      });
    });
  });

  describe('pickLatestTutorApplication', () => {
    it('prioritizes active APPROVED/PENDING application over older EXPIRED application', () => {
      const apps: TutorApplicationSnapshot[] = [
        {
          application_id: 'app-expired-first-in-array',
          status: 'EXPIRED',
          created_at: '2026-12-15T10:00:00.000Z',
          updated_at: '2026-12-15T10:45:00.000Z',
        },
        {
          application_id: 'app-approved-round2',
          status: 'APPROVED',
          created_at: '2026-12-15T11:00:00.000Z',
          updated_at: '2026-12-15T11:05:00.000Z',
        },
      ];

      const picked = pickLatestTutorApplication(apps);
      expect(picked?.application_id).toBe('app-approved-round2');
    });
  });

  describe('pickEffectiveTutorEscrowPayment', () => {
    it('picks new PENDING payment in round 2 instead of stale EXPIRED payment from round 1', () => {
      const payments: EscrowPaymentSnapshot[] = [
        {
          payment_id: 'pay-round1-expired',
          payer_user_id: 'user-gs7536',
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'EXPIRED',
          required_amount: 700000,
          created_at: '2026-12-15T10:00:00.000Z',
        },
        {
          payment_id: 'pay-round2-pending',
          payer_user_id: 'user-gs7536',
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'PENDING',
          required_amount: 700000,
          created_at: '2026-12-15T11:00:00.000Z',
        },
      ];

      const picked = pickEffectiveTutorEscrowPayment(payments, 'user-gs7536', true);
      expect(picked?.payment_id).toBe('pay-round2-pending');
      expect(picked?.status).toBe('PENDING');
    });

    it('picks PAID over PENDING if tutor already paid in current round', () => {
      const payments: EscrowPaymentSnapshot[] = [
        {
          payment_id: 'pay-expired',
          payer_user_id: 'user-gs7536',
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'EXPIRED',
          created_at: '2026-12-15T09:00:00.000Z',
        },
        {
          payment_id: 'pay-paid',
          payer_user_id: 'user-gs7536',
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'PAID',
          created_at: '2026-12-15T11:00:00.000Z',
        },
      ];

      const picked = pickEffectiveTutorEscrowPayment(payments, 'user-gs7536', true);
      expect(picked?.payment_id).toBe('pay-paid');
    });

    it('returns null when payment belongs to another tutor and unowned fallback is disabled', () => {
      const payments: EscrowPaymentSnapshot[] = [
        {
          payment_id: 'pay-other-tutor',
          payer_user_id: 'user-other',
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'PENDING',
          created_at: '2026-12-15T11:00:00.000Z',
        },
      ];

      expect(pickEffectiveTutorEscrowPayment(payments, 'user-gs7536', false)).toBeNull();
    });
  });

  describe('validateEscrowPaymentEligibility', () => {
    it('allows payment when class is WAITING_PAYMENT and deadline is in the future', () => {
      const result = validateEscrowPaymentEligibility({
        classStatus: 'WAITING_PAYMENT',
        paymentDeadline: '2026-12-16T12:00:00.000Z',
        nowMs: new Date('2026-12-16T11:59:00.000Z').getTime(),
      });
      expect(result).toEqual({ ok: true });
    });

    it('blocks payment immediately when class is already EXPIRED or CANCELLED', () => {
      const expired = validateEscrowPaymentEligibility({
        classStatus: 'EXPIRED',
        paymentDeadline: '2026-12-16T11:00:00.000Z',
        nowMs: new Date('2026-12-16T11:05:00.000Z').getTime(),
      });
      expect(expired.ok).toBe(false);
      if (!expired.ok) {
        expect(expired.reason).toBe('invalid_status');
      }

      const open = validateEscrowPaymentEligibility({
        classStatus: 'OPEN',
      });
      expect(open.ok).toBe(false);
    });

    it('blocks payment with deadline_expired when class is still WAITING_PAYMENT but deadline passed', () => {
      const overdue = validateEscrowPaymentEligibility({
        classStatus: 'WAITING_PAYMENT',
        paymentDeadline: '2026-12-16T11:00:00.000Z',
        nowMs: new Date('2026-12-16T11:00:01.000Z').getTime(),
      });
      expect(overdue).toEqual({
        ok: false,
        reason: 'deadline_expired',
        message: 'Đã hết thời hạn nộp phí giữ chỗ (Escrow), phiên thanh toán đã tự động đóng.',
      });
    });
  });
});

