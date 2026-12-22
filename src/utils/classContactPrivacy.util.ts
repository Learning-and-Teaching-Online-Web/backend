/**
 * Quy tắc xem thông tin liên hệ của lớp Offline (SĐT, email học viên, thanh toán, ticket hoàn tiền).
 * Chỉ Admin, học viên tạo lớp và gia sư đã ứng tuyển / được chỉ định / đang dạy lớp mới được xem.
 */
export interface ClassViewer {
  user_id?: string | null;
  email?: string | null;
  role?: string | null;
}

const normalize = (value: unknown): string => String(value ?? '').trim().toLowerCase();

export function canViewClassContact(
  viewer: ClassViewer | null | undefined,
  cls: any,
  viewerTutorCode?: string | null
): boolean {
  if (!viewer?.user_id) return false;
  if (viewer.role === 'admin') return true;

  if (viewer.role === 'student') {
    if (cls.student?.user_id) return cls.student.user_id === viewer.user_id;
    return normalize(cls.email) !== '' && normalize(cls.email) === normalize(viewer.email);
  }

  if (viewer.role === 'tutor') {
    if (cls.tutor?.user_id === viewer.user_id) return true;
    if ((cls.applications || []).some((app: any) => app.tutor?.user_id === viewer.user_id)) return true;
    const code = normalize(viewerTutorCode);
    return code !== '' && normalize(cls.selected_tutor_code) === code;
  }

  return false;
}

/** Bỏ thông tin liên hệ và dữ liệu nội bộ khỏi lớp trước khi trả cho người ngoài. */
export function stripClassContact(cls: any): any {
  const { phone, email, student_id, student, payments, refund_tickets, admin_note, ...publicFields } = cls;
  const withoutPhone = (tutor: any) => {
    if (!tutor) return tutor;
    const { phone: _phone, ...rest } = tutor;
    return rest;
  };
  if (publicFields.selected_tutor) publicFields.selected_tutor = withoutPhone(publicFields.selected_tutor);
  if (publicFields.assigned_tutor) publicFields.assigned_tutor = withoutPhone(publicFields.assigned_tutor);
  if (publicFields.tutor) publicFields.tutor = withoutPhone(publicFields.tutor);
  return publicFields;
}
