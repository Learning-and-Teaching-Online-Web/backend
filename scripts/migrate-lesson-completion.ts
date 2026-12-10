import 'dotenv/config';
import { prisma } from '../src/config/prisma';

async function migrateLessonCompletion() {
  console.log('--- Migrating lesson_progress table & legacy rows ---');

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "lesson_progress"
      ADD COLUMN IF NOT EXISTS "watched_seconds" INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "video_duration_seconds" INTEGER NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "video_progress_percent" DOUBLE PRECISION NOT NULL DEFAULT 0,
      ADD COLUMN IF NOT EXISTS "video_qualified" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "quiz_passed" BOOLEAN NOT NULL DEFAULT false,
      ADD COLUMN IF NOT EXISTS "passed_attempt_id" UUID;
  `);

  await prisma.$executeRawUnsafe(`
    ALTER TABLE "lesson_progress"
      ALTER COLUMN "is_completed" SET DEFAULT false,
      ALTER COLUMN "completed_at" DROP DEFAULT;
  `);

  const updatedLegacyCount = await prisma.$executeRawUnsafe(`
    UPDATE "lesson_progress"
    SET
      "video_progress_percent" = GREATEST(COALESCE("video_progress_percent", 0), 80),
      "video_qualified" = true,
      "quiz_passed" = false,
      "passed_attempt_id" = NULL,
      "is_completed" = false,
      "completed_at" = NULL,
      "updated_at" = NOW()
    WHERE "is_completed" = true
      AND "quiz_passed" = false;
  `);

  const summary = await prisma.$queryRawUnsafe<
    Array<{
      total: bigint;
      video_qualified_only: bigint;
      fully_completed: bigint;
    }>
  >(`
    SELECT
      COUNT(*)::bigint AS total,
      COUNT(*) FILTER (WHERE "video_qualified" = true AND "quiz_passed" = false)::bigint AS video_qualified_only,
      COUNT(*) FILTER (WHERE "is_completed" = true)::bigint AS fully_completed
    FROM "lesson_progress";
  `);

  console.log('Updated legacy rows count:', updatedLegacyCount);
  console.log('Current lesson_progress summary:', summary);
  console.log('--- Migration Complete ---');
}

migrateLessonCompletion()
  .catch((error) => {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

