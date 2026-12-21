import { initSync } from './pkg/viewer.js';
import module from './pkg/viewer_bg.wasm?module';
initSync({ module });
export * from './pkg/viewer.js';
