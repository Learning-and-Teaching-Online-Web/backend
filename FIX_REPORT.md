# FIX REPORT – NovaLearn Backend (`backend-main`)

- **Ngày cập nhật:** 22/12/2026
- **Nhánh sửa lỗi:** `fix/security-escrow-bugfixes`
- **Kết quả kiểm thử:**
  - `npx tsc --noEmit`: **0 lỗi**
  - `npx vitest run`: **54/54 test files PASS (540/540 tests PASS)** — mock DB 100%, không tác động dữ liệu trên Supabase thật.

---

## Tổng hợp các lỗi đã sửa (BUG-001 → BUG-012)

### BUG-001 — Chặn tự tạo tài khoản `admin` qua `POST /api/auth/google/complete`
- **Các file đã sửa:**
  - `src/utils/jwt.util.ts`: Thêm `generateGoogleSignupToken()` và `verifyGoogleSignupToken()` (vé tạm có chữ ký, thời hạn 15 phút, gắn `purpose: 'google_signup'`).
  - `src/services/auth.service.ts`:
    - `handleGoogleProfile`: Cấp `signupToken` khi `isNewUser = true`.
    - `completeGoogleSignup`: Bắt buộc kiểm tra `signupToken` hợp lệ (`401` nếu thiếu/sai/hết hạn), lấy `email`/`googleId` từ vé đã ký và chỉ cho phép `role ∈ {'student', 'tutor'}` (`403` nếu truyền `admin` hoặc vai trò khác).
  - `src/controllers/auth.controller.ts`: Truyền `signupToken` trong redirect `googleCallback` và trả đúng mã trạng thái (`401`/`403`/`400`).
- **Kiểm thử:** `src/__tests__/bugFixesVerification.test.ts`.

---

### BUG-002 — Bỏ khóa JWT mặc định & đối chiếu quyền `admin` trực tiếp với DB
- **Các file đã sửa:**
  - `src/utils/jwt.util.ts`: Xóa 2 chuỗi khóa mặc định viết cứng; ném lỗi fail-fast nếu thiếu `JWT_ACCESS_SECRET` hoặc `JWT_REFRESH_SECRET` trong biến môi trường.
  - `src/middlewares/auth.middleware.ts`: Cập nhật `requireRole(...roles)` để truy vấn đối chiếu trực tiếp `role` và `status` trong bảng `users` đối với các route nhạy cảm (`admin`), từ chối `403` nếu giả mạo role hoặc tài khoản bị `suspended`.
  - `.env` (local, không commit): Cập nhật cặp khóa JWT ngẫu nhiên 64 ký tự hex.
- **Kiểm thử:** `src/__tests__/bugFixesVerification.test.ts`.

---

### BUG-003 — Chống trừ ví hai lần (race condition) ở thanh toán giữ chỗ Escrow
- **Các file đã sửa:**
  - `src/controllers/classRequest.controller.ts`: Chuyển cả `payStudentTuition` và `payCommission` sang **interactive `$transaction` nguyên tử**:
    1. Cập nhật có điều kiện `offlineClassPayment.updateMany({ where: { payment_id, status: 'PENDING' } })`, yêu cầu `count === 1`.
    2. Trừ ví có điều kiện `wallet.updateMany({ where: { user_id, balance: { gte: amount } } })`, yêu cầu `count === 1` (tránh âm ví).
    3. Ghi `Transaction` và gắn `transaction_id` trong cùng transaction.
- **Kiểm thử:** `src/__tests__/bugFixesVerification.test.ts` (bắn 2 request song song bằng `Promise.all`).

---

### BUG-004 — Chống duyệt hoàn tiền hai lần ở `adminProcessTicket`
- **Các file đã sửa:**
  - `src/controllers/refundTicket.controller.ts`:
    - Nhánh `REJECTED` và `COMPLETED` đều dùng `refundTicket.updateMany` có điều kiện `status: { in: ['PENDING', 'APPROVED'] }` (kiểm tra `count === 1`) bên trong interactive `$transaction` trước khi cộng ví.
  - `src/services/__tests__/systemConfigPolicy.test.ts`: Cập nhật mock test tương thích với interactive `$transaction`.
- **Kiểm thử:** `src/__tests__/bugFixesVerification.test.ts`.

---

### BUG-005 — Giới hạn nạp ví nhất quán dưới ngưỡng lưu trữ cột tiền
- **Các file đã sửa:**
  - `prisma/schema.prisma`: Nâng `Wallet.balance` và `Wallet.frozen_balance` từ `@db.Decimal(10, 2)` lên `@db.Decimal(14, 2)` (đã chạy `npx prisma generate`).
  - `src/controllers/booking.controller.ts`, `src/services/booking.service.ts`, `src/controllers/tutor.controller.ts`: Giới hạn nạp mỗi lần tối đa **50.000.000 VNĐ** và tổng số dư sau khi nạp không vượt **99.000.000 VNĐ**.
- **Kiểm thử:** `src/__tests__/bugFixesVerification.test.ts`.

---

### BUG-006 — Bổ sung tác vụ tự động tất toán lớp Offline sau 7 ngày bảo hộ
- **Các file đã sửa:**
  - `prisma/schema.prisma`: Thêm giá trị `COMPLETED` vào `enum OfflineClassStatus`.
  - `src/jobs/offlineSettlement.job.ts` *(tạo mới)*: Tự động quét lớp `ACTIVE` đã quá `refund_deadline` và không có `RefundTicket` đang `PENDING`/`APPROVED`, khóa nguyên tử `ACTIVE → COMPLETED` và giải ngân 100% học phí tháng đầu về ví Gia sư.
  - `src/server.ts`: Kích hoạt `startOfflineSettlementJob()` khi khởi động server.
- **Lưu ý triển khai DB thật:** Chạy `ALTER TYPE "OfflineClassStatus" ADD VALUE IF NOT EXISTS 'COMPLETED';` trên Supabase trước khi vận hành job này.
- **Kiểm thử:** `src/__tests__/bugFixesVerification.test.ts`.

---

### BUG-007 — Chặn API `/quizzes/simulate` tự ghi điểm
- **Các file đã sửa:**
  - `src/routes/quiz.routes.ts`: Chỉ đăng ký route khi `NODE_ENV !== 'production'` và `ENABLE_QUIZ_SIMULATE === 'true'`.
  - `src/controllers/quiz.controller.ts`: Chặn trực tiếp trong `simulateAttempt`, trả `403 Forbidden` mặc định.
- **Kiểm thử:** `src/__tests__/bugFixesVerification.test.ts`.

---

### BUG-008 — Đánh dấu rõ chế độ nạp ví giả lập đồ án
- **Các file đã sửa:**
  - `src/controllers/booking.controller.ts` & `src/controllers/tutor.controller.ts`: Bổ sung cờ phản hồi `is_mock: true`, `payment_mode: 'mock_demo'` và ghi chú `(chế độ ví giả lập)`.

---

### BUG-009 — Chặn gia sư tạo nhiều tài khoản nộp trùng SĐT / ảnh bằng cấp
- **Các file đã sửa:**
  - `src/repositories/tutor.repository.ts`:
    - Thêm `normalizeVietnamesePhone()` chuẩn hóa SĐT VN và chặn `409 Conflict` nếu tài khoản gia sư khác đã dùng SĐT đó.
    - Băm `SHA-256` (24 ký tự) nội dung tệp chứng chỉ trong `addCertificate`, gắn dấu vân tay vào đường dẫn lưu trữ và chặn `409 Conflict` trước khi upload nếu tài khoản khác đã nộp cùng tệp hoặc cùng `file_url`.
  - `src/controllers/tutor.controller.ts`: Trả đúng mã HTTP `409` khi xảy ra trùng lặp.
- **Kiểm thử:** `src/services/__tests__/tutorDuplicateGuard.test.ts` (5/5 tests PASS).

---

### BUG-010 — Sửa logic chặn trùng lịch dạy Gia sư và trùng lịch học Học viên
- **Nguyên nhân trước đó:** `addSchedule` kiểm tra 2 trường không tồn tại (`is_recurring`, `day_of_week`) nên điều kiện luôn sai; `createCourse`, `updateCourse` và `createBooking` chưa kiểm tra trùng khung giờ.
- **Các file đã sửa:**
  - `src/services/course.service.ts` & `src/repositories/course.repository.ts`: Thêm `findScheduleOverlap` so sánh trực tiếp khoảng thời gian `[start_time, end_time)` (bỏ qua buổi `cancelled`, cho phép 2 buổi liền kề); áp dụng chặn `409 Conflict` cho `addSchedule`, `createCourse` và `updateCourse`.
  - `src/services/booking.service.ts` & `src/repositories/booking.repository.ts`: Thêm `findActiveOnlineSchedulesByStudentId` và chặn `409 Conflict` trong `createBooking` khi học viên đăng ký khóa Online trùng lịch với khóa đang học.
  - `src/controllers/course.controller.ts` & `src/controllers/booking.controller.ts`: Trả đúng mã HTTP `409` khi trùng lịch.
- **Kiểm thử:** `src/services/__tests__/scheduleConflict.test.ts` (10/10 tests PASS).

---

### BUG-011 — Ẩn thông tin liên hệ & dữ liệu nội bộ lớp Offline khỏi người ngoài
- **Các file đã sửa:**
  - `src/utils/classContactPrivacy.util.ts` *(tạo mới)*: Xây dựng `canViewClassContact()` và `stripClassContact()`, chỉ cho phép **Admin**, **Học viên tạo lớp**, và **Gia sư đã ứng tuyển / được chỉ định / đang dạy** xem SĐT, email, thanh toán, phiếu hoàn tiền và ghi chú quản trị; tự động lọc bỏ toàn bộ dữ liệu nhạy cảm này trước khi trả về cho người xem khác.
  - `src/controllers/classRequest.controller.ts`: Áp dụng kiểm tra quyền xem thông tin liên hệ khi trả chi tiết/danh sách lớp Offline.
- **Kiểm thử:** `src/controllers/__tests__/classContactPrivacy.test.ts` (9/9 tests PASS).

---

### BUG-012 — Chuẩn hóa và siết chặt kiểm tra nhập liệu (Input Validation) toàn hệ thống
- **Các file đã sửa:**
  - `src/utils/inputValidation.util.ts` *(tạo mới)*: Bộ hàm dùng chung kiểm tra email, SĐT Việt Nam (`0[235789]\d{8,9}` / `+84...`), chuỗi không rỗng/không toàn khoảng trắng, số hữu hạn/số nguyên trong biên hợp lệ và ngày sinh không nằm ở tương lai.
  - `src/services/auth.service.ts` (`signUp`): Chặn email sai định dạng, họ tên toàn khoảng trắng (< 2 hoặc > 100 ký tự), mật khẩu < 6 ký tự, SĐT sai định dạng, ngày sinh tương lai và `role` ngoài `{'student', 'tutor'}`.
  - `src/services/course.service.ts` (`createCourse`, `updateCourse`): Chặn tiêu đề/môn học toàn khoảng trắng, giá tiền `NaN`/âm/> 100 triệu, loại khóa học lạ, thời lượng ngoài 15–480 phút, số buổi ngoài 1–200, sĩ số ngoài 1–500.
  - `src/controllers/classRequest.controller.ts` (`create`): Chặn tên/địa chỉ toàn khoảng trắng, SĐT/email sai định dạng, học phí đề xuất âm/`NaN`, số học viên ngoài 1–20 và số buổi/tuần ngoài 1–14.
  - `src/controllers/tutor.controller.ts` (`withdrawFunds`, `addCertificate`) & `src/services/tutor.service.ts` (`updateMyProfile`): Bắt buộc tên ngân hàng & số tài khoản khi rút tiền, kiểm tra số tiền rút hợp lệ (`1` – `50.000.000 VNĐ`), chặn tên chứng chỉ toàn khoảng trắng, SĐT sai, học phí/giờ âm, năm kinh nghiệm ngoài 0–60 và năm tốt nghiệp vô lý.
- **Kiểm thử:** `src/utils/__tests__/inputValidation.test.ts` (7/7 tests PASS).
