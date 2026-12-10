import type { AttendanceStatus, SessionStatus } from '@prisma/client';

export interface ClassroomAccessResult {
  can_access: boolean;
  schedule_id: string;
  course_id: string;
  course_title?: string;
  room_id: string;
  start_time: Date;
  end_time: Date;
  user_role: 'student' | 'tutor';
  user_id: string;
  session_status?: SessionStatus;
}

export interface ClassroomAccessResponse {
  success: boolean;
  message?: string;
  data?: ClassroomAccessResult;
  error?: string;
}

export type SessionStatusInput = 'ongoing' | 'completed';

export interface UpdateSessionStatusResult {
  schedule_id: string;
  course_id: string;
  previous_status: string;
  new_status: string;
  course_completed?: boolean;
  updated_at: Date;
}

export interface UpdateSessionStatusResponse {
  success: boolean;
  message?: string;
  data?: UpdateSessionStatusResult;
  error?: string;
}

export interface AttendanceAccessLogItem {
  joined_at: string;
  left_at: string | null;
  duration_seconds: number;
}

export interface AttendanceTrackingResult {
  attendance_id: string;
  schedule_id: string;
  student_id: string;
  status: AttendanceStatus;
  first_joined_at: Date | null;
  last_left_at: Date | null;
  last_seen_at: Date | null;
  total_duration_seconds: number;
  join_count: number;
  access_logs: AttendanceAccessLogItem[];
  is_manual_override: boolean;
  note: string | null;
}

export interface StudentAttendanceDetailItem extends Omit<AttendanceTrackingResult, 'attendance_id'> {
  attendance_id: string | null;
  student_code: string | null;
  student_name: string;
  student_avatar: string | null;
  marked_by_tutor_id: string | null;
  is_currently_in_room?: boolean;
}

export interface SessionAttendanceOverview {
  schedule_id: string;
  course_id: string;
  course_title: string;
  session_number: number;
  session_title: string | null;
  session_status: SessionStatus;
  start_time: Date;
  end_time: Date;
  students: StudentAttendanceDetailItem[];
}

export interface RollCallAttendanceResult {
  schedule_id: string;
  checked_at: Date;
  present_student_ids: string[];
  absent_student_ids: string[];
  present_count: number;
  absent_count: number;
  total_enrolled: number;
  overview: SessionAttendanceOverview;
}

export interface OverrideAttendanceInput {
  scheduleId: string;
  studentId: string;
  status: AttendanceStatus;
  note?: string | null;
  tutorUserId: string;
  tutorRole: string;
}

export interface StudentCourseScheduleAttendanceItem {
  schedule_id: string;
  status: AttendanceStatus;
  first_joined_at: Date | null;
  last_left_at: Date | null;
  total_duration_seconds: number;
  is_manual_override: boolean;
  note: string | null;
}

export interface StudentCourseAttendanceResult {
  course_id: string;
  attendances: Record<string, StudentCourseScheduleAttendanceItem>;
}


