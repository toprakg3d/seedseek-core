# Seedseek Core

Trace an image into a land and water mask, then search a range of world seeds for the closest shape. [Version 0.2.0](CHANGELOG.md) adds four-way rotation, batched WebAssembly scoring and optional WebGPU terrain generation. The original north-only search is still available.

## Try it locally

With Node.js 24, run these commands in the repository root. No package installation, account or network access is needed.

```sh
node --test core.test.mjs
node example.mjs
node example.mjs --turns
```

The example draws a crescent, traces its silhouette and ranks eight synthetic worlds. Seed `5` reproduces the crescent exactly and scores `10000` basis points (100%). The four-way search also reports a clockwise rotation of `0` degrees. Change the drawing in `example.mjs` to try a different target.

## From pixels to a target

Use `analyze` and `trace` in `trace.ts` on a 512 × 256 RGBA raster. The test suite covers a filled silhouette and an edge map. The browser helper `loadPhoto` needs a DOM with image and canvas support. It decodes a single local file. UI edits and inversion happen after tracing. A target is a row-major Uint8Array of land (1) and water (0). `coarseShape` reduces each 4 × 4 block to one pixel. Eight land pixels suffice.

## From a seed interval to a match

`replayTask` in `score.mjs` accepts a decimal signed 64-bit start seed, a count, and center coordinates. Provide a coarse target, a full target and two synchronous functions `makeFast(seed, cx, cz)` and `makeFinal(seed, cx, cz)`. They return 128 × 64 and 512 × 256 binary masks respectively. The test uses synthetic masks with a known winner. Use signed decimal strings for seeds to preserve all 64 bits. A task covers 1 to 65536 seeds and its center coordinates must be multiples of 256 within ±29000000.

The coarse score ranks the entire interval. Four finalists advance to detailed scoring on land, water and coastline overlap. Scores use integer basis points, with earlier offsets winning ties. This is a shortlist heuristic and can miss a stronger full-resolution match outside those four. The optional WebGPU module uses the supplied shader for coarse ranking. It requires an explicitly provided device.

The final score weights land intersection over union at 50%, water intersection over union at 20% and coastline F1 at 30%. See `score.mjs` for integer rounding and the treatment of degenerate masks.

## Search four directions

`searchTurns` in `search.mjs` runs `turns-v2`. It accepts the same task and synchronous mask generators as `replayTask` and returns a promise. The result adds `rotation` in clockwise degrees.

```js
import {searchTurns} from './search.mjs'
import {coarseShape} from './coarse-shape.ts'
import {preset} from './trace.ts'

// Pass a world from createWorld, or supply your own makeFast and makeFinal.
async function findStar(world) {
  const finalTarget = preset('star')
  const fastTarget = coarseShape(finalTarget)
  const task = {startSeed:'-4', count:12, cx:256, cz:-512}
  return searchTurns(task, {fastTarget, finalTarget, ...world, batchSize:4})
}
```

Each seed gets its highest coarse score across 0°, 90°, 180° and 270°. Only the top four seeds across the **whole interval** reach full resolution. All four angles compete again in the final. Ties prefer the earlier seed offset and then the smaller clockwise angle. With Java 1.6.4 terrain the example above finds seed `7` at 90° with `3992` basis points.

A quarter-turn needs a taller world sample. The reference stitches the middle halves of windows at `cz ± 8192`, so keep `abs(cz) ≤ 28991808` and use the same 256-block alignment. Opposite directions share coastline and overlap calculations. The winner is checked with `score`. Use a dedicated worker for long searches. The optional `signal` is checked between batches and finalists.

## Try real terrain (optional)

The included C adapter targets Java Edition 1.6.4 Overworld terrain. To build your own `world.wasm`, install Zig 0.13.0 and use a POSIX shell. The first two commands obtain a pinned copy of [Cubiomes](https://github.com/Cubitect/cubiomes). If you already have that checkout, pass its path to the build script as the first argument.

```sh
git clone https://github.com/Cubitect/cubiomes.git cubiomes
git -C cubiomes checkout --detach e61f90580cbdd883214a8054670dacae655e59c0
sh compile-wasm.sh
node example.mjs --wasm world.wasm
node example.mjs --turns --wasm world.wasm
node example.mjs --turns --fast fast-scalar.wasm
node example.mjs --turns --fast fast-simd.wasm
node verify-wasm.mjs
```

The script builds three local modules. Only run trusted builds. `world.mjs` wraps the independent reference. `fast-world.ts` wraps the scalar and SIMD128 variants. Both reuse terrain scratch space, share the central 64 × 64 coarse area across orientations, pack binary masks into words and score complete batches inside WebAssembly. The SIMD variant requires WebAssembly SIMD128 support.

For the accelerated path, call `const fastWorld = await createFastWorld(bytes, fastTarget, finalTarget)` and pass `{fastTarget, finalTarget, fastWorld}` to `searchTurns`. Keep one instance per worker and target. Call `close()` in a `finally` block for either generator. `verify-wasm.mjs` compares both builds with the reference at the signed seed limits, at a distant center and across a batch boundary. The build script accepts an optional second argument for the output directory. Pass that directory to `node verify-wasm.mjs` as its first argument.

## Use WebGPU (optional)

Supply your own device and trusted local WGSL source strings. The modules never request an adapter. Two paths are available.

- `createGpuScreen(device, fastTarget, wgsl)` in `gpu-screen.mjs` scores batches of up to 256 supplied masks with `gpu-screen.wgsl`. Call `run(masks, signal, portraits)` for four directions. Each portrait must already be rotated clockwise into 128 × 64 order. Omit the third argument for north only.
- `createWorldScreen` in `gpu-world.mjs` generates terrain through the Mushroom layer and packs its output on the GPU. Each seed returns one 32-bit score. Supply the contents of `seed64.wgsl`, `layers.wgsl` and `world-score.wgsl` as `seed64`, `layers` and `scoring` respectively.

```js
import {createWorldScreen} from './gpu-world.mjs'
import {searchTurns} from './search.mjs'

async function searchOnDevice(device, shaders, task, fastTarget, finalTarget, fastWorld) {
  const gpu = await createWorldScreen(device, fastTarget, shaders, {capacity:256, slots:3})
  try {
    return await searchTurns(task, {fastTarget, finalTarget, fastWorld, gpu})
  } finally {
    gpu.dispose()
  }
}
```

Set `capacity` from 1 to 512 and `slots` from 1 to 3. The first batch checks up to 16 scores against CPU masks. Subsequent batches can overlap readback, with results merged in seed order. Terrain scratch buffers are shared. Each slot has its own readback buffer. The caller retains device ownership. A mismatch stops the search. The default offline tests simulate mapping and disposal without requesting hardware.

## Contributing

Start from a failing generated example, then run all tests. Include the seed interval, a synthetic fixture, time per batch, peak memory and any difference from the reference score. For GPU changes verify CPU parity and ties across batch boundaries. For tracing changes include thin contours, alpha, scaling and noisy borders. Avoid identifiable photos, service credentials and actual user inputs in test cases or issue reports. Read SECURITY.md before sharing security findings.

## License

Seedseek Core is available under the [MIT License](LICENSE). The terrain shaders adapt Cubitect's Cubiomes generation algorithm. The C adapters require a separate Cubiomes checkout. Retain the [Cubiomes MIT notice](LICENSE.cubiomes) with those shaders and any builds containing Cubiomes.
