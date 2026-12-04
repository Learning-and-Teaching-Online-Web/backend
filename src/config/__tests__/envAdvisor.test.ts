import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

describe('env.advisorEmbedDim', () => {
  const originalValue = process.env.ADVISOR_EMBED_DIM;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env.ADVISOR_EMBED_DIM;
    } else {
      process.env.ADVISOR_EMBED_DIM = originalValue;
    }
  });

  it('mặc định 1536 chiều (khớp cột vector(1536)) khi không cấu hình', async () => {
    delete process.env.ADVISOR_EMBED_DIM;
    const { env } = await import('../env');
    expect(env.advisorEmbedDim).toBe(1536);
  });

  it('dùng giá trị từ biến môi trường khi hợp lệ, và quay về 1536 khi giá trị rác', async () => {
    process.env.ADVISOR_EMBED_DIM = '768';
    const custom = await import('../env');
    expect(custom.env.advisorEmbedDim).toBe(768);

    vi.resetModules();
    process.env.ADVISOR_EMBED_DIM = 'abc';
    const invalid = await import('../env');
    expect(invalid.env.advisorEmbedDim).toBe(1536);
  });
});

describe('env.advisorReindexIntervalMinutes', () => {
  const originalValue = process.env.ADVISOR_REINDEX_INTERVAL_MINUTES;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (originalValue === undefined) {
      delete process.env.ADVISOR_REINDEX_INTERVAL_MINUTES;
    } else {
      process.env.ADVISOR_REINDEX_INTERVAL_MINUTES = originalValue;
    }
  });

  it('mặc định 30 phút; 0 là hợp lệ (tắt job); giá trị rác/âm quay về 30', async () => {
    delete process.env.ADVISOR_REINDEX_INTERVAL_MINUTES;
    expect((await import('../env')).env.advisorReindexIntervalMinutes).toBe(30);

    for (const [raw, expected] of [['0', 0], ['10', 10], ['abc', 30], ['-5', 30], ['', 30]] as const) {
      vi.resetModules();
      process.env.ADVISOR_REINDEX_INTERVAL_MINUTES = raw;
      expect((await import('../env')).env.advisorReindexIntervalMinutes).toBe(expected);
    }
  });
});
