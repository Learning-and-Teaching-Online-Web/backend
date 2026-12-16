import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('dotenv', () => ({
  default: { config: vi.fn() },
  config: vi.fn(),
}));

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

  it('mặc định 1440 phút (24h); 0 là hợp lệ (tắt job); giá trị rác/âm quay về 1440', async () => {
    delete process.env.ADVISOR_REINDEX_INTERVAL_MINUTES;
    expect((await import('../env')).env.advisorReindexIntervalMinutes).toBe(1440);

    for (const [raw, expected] of [['0', 0], ['10', 10], ['abc', 1440], ['-5', 1440], ['', 1440]] as const) {
      vi.resetModules();
      process.env.ADVISOR_REINDEX_INTERVAL_MINUTES = raw;
      expect((await import('../env')).env.advisorReindexIntervalMinutes).toBe(expected);
    }
  });
});

describe('env.advisorAiProvider', () => {
  const origProvider = process.env.ADVISOR_AI_PROVIDER;
  const origKey = process.env.NVIDIA_API_KEY;
  const origTimeout = process.env.NVIDIA_ADVISOR_TIMEOUT_MS;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    if (origProvider === undefined) delete process.env.ADVISOR_AI_PROVIDER;
    else process.env.ADVISOR_AI_PROVIDER = origProvider;
    if (origKey === undefined) delete process.env.NVIDIA_API_KEY;
    else process.env.NVIDIA_API_KEY = origKey;
    if (origTimeout === undefined) delete process.env.NVIDIA_ADVISOR_TIMEOUT_MS;
    else process.env.NVIDIA_ADVISOR_TIMEOUT_MS = origTimeout;
  });

  it('ưu tiên ADVISOR_AI_PROVIDER hoặc tự bật nvidia khi có NVIDIA_API_KEY, timeout mặc định 15000ms', async () => {
    delete process.env.ADVISOR_AI_PROVIDER;
    process.env.NVIDIA_API_KEY = 'nvapi-test';
    delete process.env.NVIDIA_ADVISOR_TIMEOUT_MS;

    const loaded = await import('../env');
    expect(loaded.env.advisorAiProvider).toBe('nvidia');
    expect(loaded.env.nvidiaAdvisorTimeoutMs).toBe(15000);

    vi.resetModules();
    process.env.ADVISOR_AI_PROVIDER = 'gemini';
    const forcedGemini = await import('../env');
    expect(forcedGemini.env.advisorAiProvider).toBe('gemini');
  });
});
