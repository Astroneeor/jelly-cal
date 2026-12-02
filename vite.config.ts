import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Dev and preview use the 52xx range so they never clash with the server (8080) or other local apps.
export default defineConfig({
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5291, strictPort: true },
  preview: { host: '127.0.0.1', port: 5292, strictPort: true },
  test: {
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx', 'src/**/*.test.ts'],
    environment: 'node',
  },
});
