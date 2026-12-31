# Changelog

## 0.2.0

First numbered release. Existing north-only callers can continue to use `replayTask`, `createWorld` and the two-argument GPU `run` method.

- Added `searchTurns` for four orientations. A single top four spans all batches. Ties use the earliest seed and then the smallest clockwise angle.
- Shared overlap and coastline work for opposite directions. Added scalar and SIMD128 WebAssembly builds with reusable terrain storage, packed scoring and a shared coarse center.
- Added four-way screening of supplied masks and optional on-device terrain generation. The terrain path combines Mushroom generation with bit packing and supports up to three in-flight readbacks.
- Extended offline tests for alpha and edge tracing, 4 × 4 ties, signed seed boundaries, orientation, staging and CPU parity. Added `verify-wasm.mjs` for locally built modules.

The integer score formula is unchanged. Enabling rotations can change the shortlist and winner. Performance depends on the generator, batch size, device and target.
