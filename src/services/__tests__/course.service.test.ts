import { describe, it, expect, vi, afterEach } from 'vitest';
import { courseService, generateSessions } from '../course.service';
import { tutorRepository } from '../../repositories/tutor.repository';
import { courseRepository } from '../../repositories/course.repository';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('courseService.generateSessions Integration Test', () => {
  it('Khóa học Thứ 2 & Thứ 4 bắt đầu 16/11/2026 sinh đủ 4 buổi chính xác', () => {
    const sessions = courseService.generateSessions({
      start_date: new Date(2026, 10, 16),
      schedules: ['mon', 'wed'],
      total_sessions: 4,
      schedule_time: '08:00',
      duration_minutes: 60,
      max_students: 2,
    });

    expect(sessions).toHaveLength(4);
    expect(sessions[0].session_number).toBe(1);
    expect(sessions[0].start_time.getDay()).toBe(1);
    expect(sessions[1].session_number).toBe(2);
    expect(sessions[1].start_time.getDay()).toBe(3);
    expect(sessions[2].session_number).toBe(3);
    expect(sessions[2].start_time.getDay()).toBe(1);
    expect(sessions[3].session_number).toBe(4);
    expect(sessions[3].start_time.getDay()).toBe(3);
  });

  it('Ném exception khi total_sessions = 0 hoặc rỗng schedules', () => {
    expect(() =>
      courseService.generateSessions({
        start_date: new Date(2026, 10, 16),
        schedules: ['mon'],
        total_sessions: 0,
      })
    ).toThrowError();

    expect(() =>
      courseService.generateSessions({
        start_date: new Date(2026, 10, 16),
        schedules: [],
        total_sessions: 4,
      })
    ).toThrowError();
  });
});

describe('courseService.listMyCourses', () => {
  it('defaults limit to 100 and sets exclude_archived when status filter is omitted', async () => {
    vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({
      tutor_id: 'tutor-001'
    } as never);
    const findAllSpy = vi.spyOn(courseRepository, 'findAll').mockResolvedValue({
      data: [],
      count: 0
    });

    await courseService.listMyCourses('user-001', {});

    expect(findAllSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        tutor_id: 'tutor-001',
        exclude_archived: true,
        page: 1,
        limit: 100
      })
    );

    await courseService.listMyCourses('user-001', { limit: '500', status: 'archived' });
    expect(findAllSpy).toHaveBeenLastCalledWith(
      expect.objectContaining({
        tutor_id: 'tutor-001',
        status: 'archived',
        exclude_archived: false,
        limit: 200
      })
    );
  });
});

