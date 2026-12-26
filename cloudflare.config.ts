import { defineConfig, exports, bindings } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'rakushifu-viewer',
    entrypoint: './worker/index.js',
    compatibilityDate: '2026-09-30',
    assets: { runWorkerFirst: true },
    env: { ASSETS: bindings.assets() },
    exports: {
      SessionObject: exports.durableObject({ storage: 'sqlite' }),
      ManualShiftObject: exports.durableObject({ storage: "sqlite" }),
      WageObject: exports.durableObject({ storage: 'sqlite' }),
      LoginLimitObject: exports.durableObject({ storage: 'sqlite' }),
    },
  },
});
