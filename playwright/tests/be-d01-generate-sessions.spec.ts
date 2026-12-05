import { test, expect, APIRequestContext } from '@playwright/test';
import { BASE_URL, apiPause, resolveAuthToken } from '../helpers/apiClient';

test.describe('[BE-D01] generateSessions — Playwright API Integration Tests', () => {
  let anonReq: APIRequestContext;
  let tutorReq: APIRequestContext;
  let studentToken = '';
  let pendingTutorToken = '';
  let tutorToken = '';
  let courseId = '';

  test.beforeAll(async ({ playwright }) => {
    anonReq = await playwright.request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: { 'Content-Type': 'application/json' },
    });

    tutorToken = await resolveAuthToken(anonReq, {
      tokenEnv: process.env.TUTOR_TOKEN,
      emailEnv: process.env.TUTOR_EMAIL,
      passwordEnv: process.env.TUTOR_PASSWORD,
      roleLabel: 'tutor',
    });

    studentToken = await resolveAuthToken(anonReq, {
      tokenEnv: process.env.STUDENT_TOKEN,
      emailEnv: process.env.STUDENT_EMAIL,
      passwordEnv: process.env.STUDENT_PASSWORD,
      roleLabel: 'student',
    });

    pendingTutorToken = await resolveAuthToken(anonReq, {
      tokenEnv: process.env.PENDING_TUTOR_TOKEN,
      emailEnv: process.env.PENDING_TUTOR_EMAIL,
      passwordEnv: process.env.PENDING_TUTOR_PASSWORD,
      roleLabel: 'pending tutor',
    });

    if (!tutorToken) {
      return;
    }

    tutorReq = await playwright.request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: {
        Authorization: `Bearer ${tutorToken}`,
        'Content-Type': 'application/json',
      },
    });

    const createRes = await tutorReq.post(`${BASE_URL}/courses`, {
      data: {
        title: '[PLAYWRIGHT-TEST] Khóa học BE-D01 generateSessions',
        subject: 'Toán',
        type: 'online',
        description: 'Test tự động sinh lịch buổi học',
        price: 500000,
        total_sessions: 20,
      },
    });

    expect(createRes.status()).toBeLessThan(300);
    const body = await createRes.json();
    courseId = body.data?.course_id || '';
    expect(courseId).toBeTruthy();
  });

  test.afterAll(async () => {
    if (tutorReq && courseId) {
      await tutorReq.delete(`${BASE_URL}/courses/${courseId}`).catch(() => {});
    }
    if (tutorReq) await tutorReq.dispose();
    if (anonReq) await anonReq.dispose();
  });

  // ─────────────────────────────────────────────
  // NHÓM 1: Happy Path
  // ─────────────────────────────────────────────

  test('TC-D01-01: Sinh đúng 4 buổi T2 & T4, duration 90 phút', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-01: Tạo lịch 4 buổi T2 & T4');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-07',
        schedules: ['mon', 'wed'],
        total_sessions: 4,
        duration_minutes: 90,
        schedule_time: '08:00',
        max_students: 1,
      },
    });

    expect(res.status()).toBe(200);
    const { data } = await res.json();

    expect(Array.isArray(data)).toBeTruthy();
    expect(data).toHaveLength(4);
    expect(data[0].session_number).toBe(1);
    expect(data[0].status).toBe('upcoming');
    expect(data[0].booked_count).toBe(0);

    const days = data.map((s: any) => new Date(s.start_time).getDay());
    days.forEach((d: number) => expect([1, 3]).toContain(d));

    const diff = new Date(data[0].end_time).getTime() - new Date(data[0].start_time).getTime();
    expect(diff).toBe(90 * 60 * 1000);
  });

  test('TC-D01-02: start_date không trùng ngày học → tự tìm ngày hợp lệ đầu tiên', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-02: Kiểm tra auto-seek ngày hợp lệ đầu tiên');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-02', // Thứ 4
        schedules: ['mon'],
        total_sessions: 2,
        duration_minutes: 60,
      },
    });

    expect(res.status()).toBe(200);
    const { data } = await res.json();
    expect(data).toHaveLength(2);
    expect(new Date(data[0].start_time).getDay()).toBe(1);
    expect(new Date(data[0].start_time).getTime()).toBeGreaterThanOrEqual(
      new Date('2026-12-07T00:00:00').getTime()
    );
  });

  test('TC-D01-03: Hỗ trợ định dạng tiếng Việt ["Thứ 2", "Thứ 4"]', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-03: Định dạng tiếng Việt');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-07',
        schedules: ['Thứ 2', 'Thứ 4'],
        total_sessions: 4,
        duration_minutes: 60,
      },
    });

    expect(res.status()).toBe(200);
    const { data } = await res.json();
    expect(data).toHaveLength(4);
  });

  test('TC-D01-04: Hỗ trợ định dạng số [1, 3] (T2=1, T4=3)', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-04: Định dạng số [1, 3]');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-07',
        schedules: [1, 3],
        total_sessions: 4,
        duration_minutes: 60,
      },
    });

    expect(res.status()).toBe(200);
    const { data } = await res.json();
    expect(data).toHaveLength(4);
  });

  test('TC-D01-05: Sinh 8 buổi T6, mỗi buổi cách đúng 7 ngày', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-05: 8 buổi Thứ 6 cách nhau 7 ngày');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-04',
        schedules: ['fri'],
        total_sessions: 8,
        duration_minutes: 120,
      },
    });

    expect(res.status()).toBe(200);
    const { data } = await res.json();
    expect(data).toHaveLength(8);
    for (let i = 0; i < data.length; i++) {
      expect(new Date(data[i].start_time).getDay()).toBe(5);
      if (i > 0) {
        const diffDays =
          (new Date(data[i].start_time).getTime() - new Date(data[i - 1].start_time).getTime()) /
          (24 * 60 * 60 * 1000);
        expect(diffDays).toBe(7);
      }
    }
  });

  test('TC-D01-06: Sinh lịch T2 đến T6 (5 buổi/tuần)', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-06: Lịch 5 buổi/tuần T2-T6');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-07',
        schedules: ['mon', 'tue', 'wed', 'thu', 'fri'],
        total_sessions: 10,
        duration_minutes: 60,
      },
    });

    expect(res.status()).toBe(200);
    const { data } = await res.json();
    expect(data).toHaveLength(10);
  });

  // ─────────────────────────────────────────────
  // NHÓM 2: Edge Cases — Lỗi đầu vào
  // ─────────────────────────────────────────────

  test('TC-D01-07: total_sessions = 0 → lỗi 400', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-07: Kiểm tra total_sessions = 0');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: '2026-12-07', schedules: ['mon'], total_sessions: 0 },
    });
    expect(res.status()).toBe(400);
  });

  test('TC-D01-08: total_sessions âm → lỗi 400', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-08: Kiểm tra total_sessions âm');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: '2026-12-07', schedules: ['mon'], total_sessions: -5 },
    });
    expect(res.status()).toBe(400);
  });

  test('TC-D01-09: schedules rỗng [] → lỗi 400', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-09: Kiểm tra schedules rỗng');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: '2026-12-07', schedules: [], total_sessions: 4 },
    });
    expect(res.status()).toBe(400);
  });

  test('TC-D01-10: schedules không hợp lệ → lỗi 400', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-10: Kiểm tra schedules không hợp lệ');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: '2026-12-07', schedules: ['xyz', 'abc'], total_sessions: 4 },
    });
    expect(res.status()).toBe(400);
  });

  test('TC-D01-11: start_date sai định dạng → lỗi 400', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-11: Kiểm tra start_date sai định dạng');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: 'ngay-sai', schedules: ['mon'], total_sessions: 4 },
    });
    expect(res.status()).toBe(400);
  });

  test('TC-D01-12: thiếu start_date → lỗi 400', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-12: Kiểm tra thiếu start_date');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { schedules: ['mon'], total_sessions: 4 },
    });
    expect(res.status()).toBe(400);
  });

  test('TC-D01-13: duration_minutes = 0 → lỗi 400', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-13: Kiểm tra duration_minutes = 0');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-07',
        schedules: ['mon'],
        total_sessions: 4,
        duration_minutes: 0,
      },
    });
    expect(res.status()).toBe(400);
  });

  test('TC-D01-14: duration_minutes âm → lỗi 400', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-14: Kiểm tra duration_minutes âm');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-07',
        schedules: ['mon'],
        total_sessions: 4,
        duration_minutes: -30,
      },
    });
    expect(res.status()).toBe(400);
  });

  // ─────────────────────────────────────────────
  // NHÓM 3: Phân quyền (Auth & Role)
  // ─────────────────────────────────────────────

  test('TC-D01-15: Không có Authorization header → 401', async () => {
    test.skip(!courseId, 'Chưa tạo được courseId');
    await apiPause('TC-D01-15: Gọi API không có token');

    const res = await anonReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: '2026-12-07', schedules: ['mon'], total_sessions: 2 },
    });
    expect(res.status()).toBe(401);
  });

  test('TC-D01-16: Token không hợp lệ → 401', async ({ playwright }) => {
    test.skip(!courseId, 'Chưa tạo được courseId');
    await apiPause('TC-D01-16: Gọi API với token giả');

    const badReq = await playwright.request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: {
        Authorization: 'Bearer invalid_token_xyz',
        'Content-Type': 'application/json',
      },
    });
    const res = await badReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: '2026-12-07', schedules: ['mon'], total_sessions: 2 },
    });
    expect(res.status()).toBe(401);
    await badReq.dispose();
  });

  test('TC-D01-17: Student không được tạo lịch học → 403', async ({ playwright }) => {
    test.skip(!studentToken || !courseId, 'Thiếu STUDENT_TOKEN hoặc courseId');
    await apiPause('TC-D01-17: Student gọi API tạo lịch học');

    const studentReq = await playwright.request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: {
        Authorization: `Bearer ${studentToken}`,
        'Content-Type': 'application/json',
      },
    });
    const res = await studentReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: '2026-12-07', schedules: ['mon'], total_sessions: 2 },
    });
    expect(res.status()).toBe(403);
    await studentReq.dispose();
  });

  test('TC-D01-18: Gia sư chưa duyệt (pending) → 403', async ({ playwright }) => {
    test.skip(!pendingTutorToken || !courseId, 'Thiếu PENDING_TUTOR_TOKEN hoặc courseId');
    await apiPause('TC-D01-18: Gia sư pending gọi API tạo lịch học');

    const pendingReq = await playwright.request.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: {
        Authorization: `Bearer ${pendingTutorToken}`,
        'Content-Type': 'application/json',
      },
    });
    const res = await pendingReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: { start_date: '2026-12-07', schedules: ['mon'], total_sessions: 2 },
    });
    expect(res.status()).toBe(403);
    await pendingReq.dispose();
  });

  // ─────────────────────────────────────────────
  // NHÓM 4: Tính nhất quán dữ liệu
  // ─────────────────────────────────────────────

  test('TC-D01-19..21: Đủ field bắt buộc, session_number tăng liên tục và đúng duration', async () => {
    test.skip(!tutorToken, 'Thiếu TUTOR_TOKEN hoặc TUTOR_EMAIL/TUTOR_PASSWORD');
    await apiPause('TC-D01-19..21: Kiểm tra cấu trúc & tính nhất quán dữ liệu session');

    const res = await tutorReq.post(`${BASE_URL}/courses/${courseId}/schedules`, {
      data: {
        start_date: '2026-12-07',
        schedules: ['mon', 'wed'],
        total_sessions: 4,
        duration_minutes: 90,
      },
    });

    expect(res.status()).toBe(200);
    const { data } = await res.json();
    expect(data).toHaveLength(4);

    data.forEach((session: any, idx: number) => {
      expect(session).toHaveProperty('session_number');
      expect(session).toHaveProperty('start_time');
      expect(session).toHaveProperty('end_time');
      expect(session).toHaveProperty('booked_count');
      expect(session).toHaveProperty('max_slot');
      expect(session).toHaveProperty('status');
      expect(session.session_number).toBe(idx + 1);

      const diff = new Date(session.end_time).getTime() - new Date(session.start_time).getTime();
      expect(diff).toBe(90 * 60 * 1000);
    });
  });
});
