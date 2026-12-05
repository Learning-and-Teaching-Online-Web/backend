import { test, expect } from '@playwright/test';
import { BASE_URL, apiPause, resolveAuthToken } from '../helpers/apiClient';

test.describe('Backend Core & Offline Module API Smoke Tests', () => {
  test('API-01: Lấy danh sách khóa học công khai (GET /courses)', async ({ request }) => {
    await apiPause('API-01: GET /courses');
    const res = await request.get(`${BASE_URL}/courses`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
  });

  test('API-02: Lấy danh sách môn học và khối lớp (GET /subjects, /grades)', async ({ request }) => {
    await apiPause('API-02: GET /subjects & GET /grades');
    const [subjectsRes, gradesRes] = await Promise.all([
      request.get(`${BASE_URL}/subjects`),
      request.get(`${BASE_URL}/grades`),
    ]);
    expect(subjectsRes.status()).toBe(200);
    expect(gradesRes.status()).toBe(200);
  });

  test('API-03: Lấy danh sách gia sư (GET /tutors)', async ({ request }) => {
    await apiPause('API-03: GET /tutors');
    const res = await request.get(`${BASE_URL}/tutors`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(body.success).toBe(true);
  });

  test('API-04: Lấy danh sách lớp học mở (GET /class-requests/open)', async ({ request }) => {
    await apiPause('API-04: GET /class-requests/open');
    const res = await request.get(`${BASE_URL}/class-requests/open`);
    expect(res.status()).toBe(200);
    const body = await res.json();
    expect(Array.isArray(body.data)).toBe(true);
    expect(typeof body.total).toBe('number');
  });

  test('API-05: Đăng nhập sai mật khẩu trả về 401', async ({ request }) => {
    await apiPause('API-05: POST /auth/signin sai mật khẩu');
    const res = await request.post(`${BASE_URL}/auth/signin`, {
      data: {
        email: process.env.STUDENT_EMAIL || 'nonexistent@example.com',
        password: 'wrong_password_123',
      },
    });
    expect([400, 401]).toContain(res.status());
  });

  test('API-06: Đăng nhập Student thành công và lấy thông tin khóa học của Tutor', async ({ request }) => {
    const studentToken = await resolveAuthToken(request, {
      tokenEnv: process.env.STUDENT_TOKEN,
      emailEnv: process.env.STUDENT_EMAIL,
      passwordEnv: process.env.STUDENT_PASSWORD,
      roleLabel: 'student',
    });
    test.skip(!studentToken, 'Thiếu thông tin đăng nhập Student trong .env.test');

    await apiPause('API-06: Kiểm tra phân quyền Student gọi /courses/my-courses bị chặn 403');
    const res = await request.get(`${BASE_URL}/courses/my-courses`, {
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    expect(res.status()).toBe(403);
  });
});
