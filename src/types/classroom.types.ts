import type { AttendanceStatus } from '@prisma/client';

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


