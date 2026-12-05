import { defineConfig } from '@playwright/test';
import dotenv from 'dotenv';
import path from 'path';

// Load backend/playwright/.env.test first, fallback to backend/.env
dotenv.config({ path: path.resolve(__dirname, 'playwright/.env.test') });
dotenv.config({ path: path.resolve(__dirname, '.env') });

export default defineConfig({
  testDir: './playwright/tests',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [
    ['list'],
    ['html', { outputFolder: 'playwright/report', open: 'never' }],
  ],
  use: {
    baseURL: process.env.BASE_URL || 'http://localhost:5000/api',
    extraHTTPHeaders: {
      'Content-Type': 'application/json',
    },
  },
});
