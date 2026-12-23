import dotenv from 'dotenv';
dotenv.config({ path: process.env.DOTENV_CONFIG_PATH || '.env' });

import { prisma } from '../src/config/prisma';
import { platformCommissionService } from '../src/services/platformCommission.service';

async function main() {
  console.log('[backfill-commission-logs] Starting backfill...');
  const result = await platformCommissionService.backfillAll();
  console.log('[backfill-commission-logs] Completed:', result);
}

main()
  .catch((err) => {
    console.error('[backfill-commission-logs] Failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
