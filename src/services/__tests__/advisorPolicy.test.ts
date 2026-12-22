import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv } = vi.hoisted(() => ({
  mockEnv: { escrowPaymentDeadlineHours: 48 }
}));

vi.mock('../../config/env', () => ({
  env: mockEnv
}));

import { hashContent } from '../../utils/advisorText';
import { ADVISOR_GLOSSARY, buildGlossaryDocs } from '../advisorGlossary';
import {
  ADVISOR_POLICY_IDS,
  PLACEMENT_FEE_PERCENT,
  PLATFORM_FEE_PERCENT,
  REFUND_WINDOW_DAYS,
  buildPolicyDocs,
  getAdvisorPolicyEntries,
  getPolicyFaqs
} from '../advisorPolicy';

describe('advisorPolicy — Kho chính sách (BE-ADV-03)', () => {
  beforeEach(() => {
    mockEnv.escrowPaymentDeadlineHours = 48;
  });

  it('đủ 11 chính sách theo đúng thứ tự, mỗi chính sách 1 chunk với entity_key = id', () => {
    const entries = getAdvisorPolicyEntries();
    expect(entries.map((entry) => entry.id)).toEqual([...ADVISOR_POLICY_IDS]);
    expect(ADVISOR_POLICY_IDS).toEqual([
      'buy_online_video',
      'wallet',
      'offline_flow',
      'escrow_48h',
      'refund_7_days',
      'role_restrictions',
      'free_course',
      'video_moderation',
      'attendance',
      'ai_privacy',
      'copyright_payout'
    ]);

    const docs = buildPolicyDocs();
    expect(docs).toHaveLength(11);
    docs.forEach((chunk, index) => {
      expect(chunk.entity_type).toBe('policy');
      expect(chunk.entity_key).toBe(ADVISOR_POLICY_IDS[index]);
      expect(chunk.chunk_index).toBe(0);
      expect(chunk.content_hash).toBe(hashContent(chunk.content));
      expect(chunk.content.length).toBeLessThanOrEqual(900);
    });
  });

  it('số liệu khớp code nghiệp vụ: 48 giờ, 35%, 7 ngày, phạt 20% / 20%, hoàn 85%, phí nền tảng 10%', () => {
    const byId = Object.fromEntries(getAdvisorPolicyEntries().map((entry) => [entry.id, entry.content]));

    expect(PLACEMENT_FEE_PERCENT).toBe(35);
    expect(REFUND_WINDOW_DAYS).toBe(7);
    expect(PLATFORM_FEE_PERCENT).toBe(10);

    expect(byId.escrow_48h).toContain('48 giờ');
    expect(byId.escrow_48h).toContain('35%');
    expect(byId.refund_7_days).toContain('7 ngày');
    expect(byId.refund_7_days).toContain('phạt 20% học phí');
    expect(byId.refund_7_days).toContain('phạt 20% phí nhận lớp');
    expect(byId.refund_7_days).toContain('hoàn 85% học phí tháng đầu');
    expect(byId.refund_7_days).toContain('hoàn 80%');
    expect(byId.buy_online_video).toContain('90%');
    expect(byId.buy_online_video).toContain('10% phí dịch vụ');
  });

  it('số giờ ký quỹ lấy từ cấu hình env, đổi cấu hình thì nội dung và hash đổi theo', () => {
    const before = buildPolicyDocs().find((chunk) => chunk.entity_key === 'escrow_48h');

    mockEnv.escrowPaymentDeadlineHours = 72;
    const after = buildPolicyDocs().find((chunk) => chunk.entity_key === 'escrow_48h');

    expect(before?.content).toContain('48 giờ');
    expect(after?.content).toContain('72 giờ');
    expect(after?.content).not.toContain('48 giờ');
    expect(after?.content_hash).not.toBe(before?.content_hash);
  });

  it('trả lời được các câu hỏi chính: hủy lớp mất bao nhiêu, ai được mua, khóa online có hoàn tiền không', () => {
    const byId = Object.fromEntries(getAdvisorPolicyEntries().map((entry) => [entry.id, entry.content]));

    expect(byId.refund_7_days).toMatch(/hủy lớp/);
    expect(byId.refund_7_days).toContain('Khóa Online và Video không có hoàn tiền');
    expect(byId.buy_online_video).toContain('chưa có chức năng hoàn tiền');
    expect(byId.role_restrictions).toContain('Chỉ tài khoản học viên');
    expect(byId.free_course).toContain('0 đồng');

    const faqs = getPolicyFaqs();
    expect(faqs.length).toBeGreaterThanOrEqual(5);
    expect(faqs[0].answer).toContain('90%');
  });
});

describe('advisorGlossary — Từ điển ngữ cảnh (BE-ADV-03)', () => {
  it('mỗi mục có slug duy nhất, có từ khóa và nghĩa; slug dạng chữ thường-gạch-ngang', () => {
    const keys = ADVISOR_GLOSSARY.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of ADVISOR_GLOSSARY) {
      expect(entry.key).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(entry.terms.length).toBeGreaterThan(0);
      expect(entry.meaning.trim().length).toBeGreaterThan(20);
    }
  });

  it('phủ các cụm từ mơ hồ quan trọng và ánh xạ đúng hướng', () => {
    const docs = buildGlossaryDocs();
    const find = (key: string): string => docs.find((chunk) => chunk.entity_key === key)?.content ?? '';

    expect(find('mat-goc')).toContain('"mất gốc"');
    expect(find('mat-goc')).toContain('căn bản');
    expect(find('thi-vao-10')).toContain('lớp 9');
    expect(find('thi-vao-10')).toContain('"thi chuyển cấp"');
    expect(find('tieng-anh-giao-tiep')).toContain('Tiếng Anh');
    expect(find('hoc-tai-nha')).toContain('Offline');
    expect(find('tu-hoc-gio-ranh')).toContain('Video');
    expect(find('hoc-co-giao-vien')).toContain('Online');
  });

  it('chunk glossary đúng dạng, chứa mọi từ khóa của mục và không quá dài', () => {
    const docs = buildGlossaryDocs();
    expect(docs).toHaveLength(ADVISOR_GLOSSARY.length);

    docs.forEach((chunk, index) => {
      const entry = ADVISOR_GLOSSARY[index];
      expect(chunk.entity_type).toBe('glossary');
      expect(chunk.entity_key).toBe(entry.key);
      expect(chunk.chunk_index).toBe(0);
      expect(chunk.content_hash).toBe(hashContent(chunk.content));
      expect(chunk.content.length).toBeLessThanOrEqual(800);
      for (const term of entry.terms) {
        expect(chunk.content).toContain(`"${term}"`);
      }
    });
  });

  it('không chứa giá tiền cụ thể (thông tin thay đổi theo thời gian)', () => {
    for (const chunk of buildGlossaryDocs()) {
      expect(chunk.content).not.toMatch(/\d[\d.,]*\s?(đồng|vnđ|vnd|triệu|nghìn|ngàn)/iu);
      expect(chunk.content).not.toMatch(/\d+k(?![\p{L}])/iu);
    }
  });
});
