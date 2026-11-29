import { defineConfig } from 'vite';

export default defineConfig({
  base: './',
  build: { target: 'es2021' },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
} as any);
