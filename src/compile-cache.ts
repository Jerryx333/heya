import { migrateEnvironment } from './platform/legacy-brand.ts';

migrateEnvironment();

// The bin/ entry points start node with NODE_COMPILE_CACHE set to the repo's
// .node-compile-cache (marked by HEYA_OWN_COMPILE_CACHE=1), so modules load about twice as
// fast after the first run; Node checks each entry against its source, so an edited file
// only misses the cache. Node reads the variable once at startup; this preload
// (node --import) then drops both, so the agents and tools heya starts do not inherit them.
// A NODE_COMPILE_CACHE the caller set itself carries no marker and is left alone.
if (process.env.HEYA_OWN_COMPILE_CACHE === '1') {
  delete process.env.NODE_COMPILE_CACHE;
  delete process.env.HEYA_OWN_COMPILE_CACHE;
}
