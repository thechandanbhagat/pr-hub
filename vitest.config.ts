import { defineConfig } from 'vitest/config';
import path from 'path';

export default defineConfig({
  resolve: {
    alias: {
      // Redirect the vscode module to a hand-rolled stub so unit tests run
      // in plain Node without a VS Code host process.
      vscode: path.resolve(__dirname, 'tests/unit/__mocks__/vscode.ts'),
    },
  },
  test: {
    include: ['tests/unit/**/*.test.ts'],
    globals: true,
    environment: 'node',
  },
});
