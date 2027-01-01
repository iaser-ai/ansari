import { defineConfig } from '@playwright/test';
export default defineConfig({ testDir: '.', timeout: 170_000, workers: 1, reporter: 'line', outputDir: './out' });
