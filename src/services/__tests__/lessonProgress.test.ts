import { describe, expect, it } from 'vitest';
import { computeVideoCourseProgressSummary } from '../course.service';
import { computeEnrolledCourseProgress } from '../booking.service';

describe('lessonProgress calculation helpers', () => {
  it('tính chính xác tiến độ khóa video theo số bài giảng hoàn thành', () => {
    const lessons = [{ lesson_id: 'l1' }, { lesson_id: 'l2' }, { lesson_id: 'l3' }];

    expect(computeVideoCourseProgressSummary([], new Set())).toEqual({
      completed_lesson_ids: [],
      total_lessons: 0,
      completed_lessons: 0,
      progress: 0
    });

    expect(computeVideoCourseProgressSummary(lessons, new Set(['l1']))).toEqual({
      completed_lesson_ids: ['l1'],
      total_lessons: 3,
      completed_lessons: 1,
      progress: 33.33
    });

    expect(computeVideoCourseProgressSummary(lessons, new Set(['l1', 'l2', 'l3']))).toEqual({
      completed_lesson_ids: ['l1', 'l2', 'l3'],
      total_lessons: 3,
      completed_lessons: 3,
      progress: 100
    });
  });

  it('tính tổng số bài thật từ course.lessons cho khóa video thay vì total_sessions', () => {
    const booking = {
      status: 'confirmed',
      course: {
        type: 'video',
        total_sessions: 10,
        lessons: [{ lesson_id: 'react-1' }, { lesson_id: 'react-2' }],
        schedules: []
      }
    };

    expect(computeEnrolledCourseProgress(booking, new Set())).toEqual({
      completed_sessions: 0,
      total_sessions: 2,
      progress: 0
    });

    expect(computeEnrolledCourseProgress(booking, new Set(['react-1']))).toEqual({
      completed_sessions: 1,
      total_sessions: 2,
      progress: 50
    });
  });

  it('giữ nguyên cách tính theo lịch học cho khóa online live', () => {
    const booking = {
      status: 'confirmed',
      course: {
        type: 'online',
        total_sessions: 4,
        lessons: [],
        schedules: [
          { status: 'completed' },
          { status: 'completed' },
          { status: 'upcoming' },
          { status: 'upcoming' }
        ]
      }
    };

    expect(computeEnrolledCourseProgress(booking, new Set())).toEqual({
      completed_sessions: 2,
      total_sessions: 4,
      progress: 50
    });
  });
});

