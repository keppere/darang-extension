import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// The SDK carries types for the host modules and source for the shared ones; the modules with no host runtime behind
// them (the define helpers, the test kit) also ship as bundled JavaScript, which these aliases point at.
const kit = (id: string) => resolve(__dirname, `sdk/types/${id.slice(1)}.js`);

export default defineConfig({
  define: {
    __DARANG_TEST_PUBLIC_KEY__: JSON.stringify(''),
    __DARANG_TEST_KEYS_IN_PACKAGED__: JSON.stringify(false),
    __DARANG_CORE_IPC_PREFIXES__: JSON.stringify([])
  },
  test: {
    include: ['**/*.test.{ts,tsx}'],
    // *.host.test.ts need the host app; they run in the host's CI, against this repo as its submodule.
    exclude: [
      '**/node_modules/**',
      'out-ext/**',
      '**/*.host.test.{ts,tsx}',
      '**/*.integration.test.ts'
    ]
  },
  resolve: {
    alias: {
      '@host/main/define': kit('@host/main/define'),
      '@host/renderer/define': kit('@host/renderer/define'),
      '@host/worker/define': kit('@host/worker/define'),
      '@host/main/testing/dialectOps': kit('@host/main/testing/dialectOps'),
      '@host/main/testing/adapters': kit('@host/main/testing/adapters'),
      '@host/shared': resolve(__dirname, 'sdk/src/shared/extension-api'),
      '@shared': resolve(__dirname, 'sdk/src/shared'),
      '@core': resolve(__dirname, 'sdk/src/core'),
      '@ext': __dirname
    }
  }
});
