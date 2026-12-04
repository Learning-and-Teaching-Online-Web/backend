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
