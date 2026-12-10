import 'dotenv/config';
import crypto from 'crypto';
import { prisma } from '../src/config/prisma';

function generateRandomStudentCode(): string {
  return `HV${crypto.randomInt(100000, 1000000)}`;
}

async function generateUniqueCode(existingCodes: Set<string>, maxAttempts = 20): Promise<string> {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const candidate = generateRandomStudentCode();
    if (existingCodes.has(candidate)) {
      continue;
    }

    const foundInDb = await prisma.studentProfile.findUnique({
      where: { student_code: candidate },
      select: { student_id: true }
    });
    if (!foundInDb) {
      return candidate;
    }

    existingCodes.add(candidate);
  }

  throw new Error(`Không thể sinh mã học viên duy nhất sau ${maxAttempts} lần thử`);
}

async function backfillStudentCodes() {
  console.log('--- Starting Backfill Student Codes ---');

  const existingRows = await prisma.studentProfile.findMany({
    where: { student_code: { not: null } },
    select: { student_code: true }
  });

  const existingCodes = new Set<string>(
    existingRows
      .map((row) => row.student_code)
      .filter((code): code is string => typeof code === 'string' && code.length > 0)
  );

  const missingStudents = await prisma.studentProfile.findMany({
    where: {
      OR: [{ student_code: null }, { student_code: '' }]
    },
    select: {
      student_id: true,
      full_name: true
    },
    orderBy: { created_at: 'asc' }
  });

  console.log(
    `Existing coded students: ${existingCodes.size}. Missing student_code: ${missingStudents.length}.`
  );

  let updatedCount = 0;
  for (const student of missingStudents) {
    let savedCode: string | null = null;

    for (let retry = 1; retry <= 5; retry++) {
      const code = await generateUniqueCode(existingCodes);
      try {
        await prisma.studentProfile.update({
          where: { student_id: student.student_id },
          data: { student_code: code }
        });
        existingCodes.add(code);
        savedCode = code;
        break;
      } catch (err: any) {
        if (err?.code === 'P2002') {
          existingCodes.add(code);
          continue;
        }
        throw err;
      }
    }

    if (!savedCode) {
      throw new Error(`Không thể gán student_code cho student_id=${student.student_id}`);
    }

    updatedCount++;
    console.log(
      `[${updatedCount}/${missingStudents.length}] Updated ${student.student_id} (${student.full_name || 'N/A'}) -> ${savedCode}`
    );
  }

  const remainingNullCount = await prisma.studentProfile.count({
    where: {
      OR: [{ student_code: null }, { student_code: '' }]
    }
  });
  const totalStudents = await prisma.studentProfile.count();

  console.log(
    `--- Backfill Complete: updated=${updatedCount}, total_students=${totalStudents}, remaining_missing=${remainingNullCount} ---`
  );

  if (remainingNullCount > 0) {
    throw new Error(`Vẫn còn ${remainingNullCount} học viên chưa có student_code!`);
  }
}

backfillStudentCodes()
  .catch((error) => {
    console.error('Backfill failed:', error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
