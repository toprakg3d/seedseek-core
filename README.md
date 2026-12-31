# Seedseek Core

Trace an image into a land and water mask, then search a range of world seeds for the closest shape. This repository contains the offline algorithms used by Seedseek, including CPU scoring and an optional WebGPU screening pass.

## Try it locally

With Node.js 24, run these commands in the repository root. No package installation, account or network access is needed.

```sh
node --test core.test.mjs
node example.mjs
```

The example draws a crescent, traces its silhouette and ranks eight synthetic worlds. Seed `5` reproduces the crescent exactly and scores `10000` basis points (100%). Change the drawing in `example.mjs` to try a different target.

## From pixels to a target

Use `analyze` and `trace` in `trace.ts` on a 512 × 256 RGBA raster. The test suite covers a filled silhouette and an edge map. The browser helper `loadPhoto` needs a DOM with image and canvas support. It decodes a single local file. UI edits and inversion happen after tracing. A target is a row-major Uint8Array of land (1) and water (0). `coarseShape` reduces each 4 × 4 block to one pixel. Eight land pixels suffice.

## From a seed interval to a match

`replayTask` in `score.mjs` accepts a decimal signed 64-bit start seed, a count, and center coordinates. Provide a coarse target, a full target and two synchronous functions `makeFast(seed, cx, cz)` and `makeFinal(seed, cx, cz)`. They return 128 × 64 and 512 × 256 binary masks respectively. The test uses synthetic masks with a known winner. Use signed decimal strings for seeds to preserve all 64 bits. A task covers 1 to 65536 seeds and its center coordinates must be multiples of 256 within ±29000000.

The coarse score ranks the entire interval. Four finalists advance to detailed scoring on land, water and coastline overlap. Scores use integer basis points, with earlier offsets winning ties. This is a shortlist heuristic and can miss a stronger full-resolution match outside those four. The optional WebGPU module uses the supplied shader for coarse ranking. It requires an explicitly provided device.

The final score weights land intersection over union at 50%, water intersection over union at 20% and coastline F1 at 30%. See `score.mjs` for integer rounding and the treatment of degenerate masks.

## Try real terrain (optional)

The included C adapter targets Java Edition 1.6.4 Overworld terrain. To build your own `world.wasm`, install Zig 0.13.0 and use a POSIX shell. The first two commands obtain a pinned copy of [Cubiomes](https://github.com/Cubitect/cubiomes). If you already have that checkout, pass its path to the build script as the first argument.

```sh
git clone https://github.com/Cubitect/cubiomes.git cubiomes
git -C cubiomes checkout --detach e61f90580cbdd883214a8054670dacae655e59c0
sh compile-wasm.sh
node example.mjs --wasm world.wasm
```

The example now compares the same crescent against terrain from seeds 0 through 7 around the origin. Only run a trusted local module. `world.mjs` provides the two mask generators and a `close()` method to release their working memory.

## Contributing

Start from a failing generated example, then run all tests. Include the seed interval, a synthetic fixture, time per batch, peak memory and any difference from the reference score. For GPU changes verify CPU parity and ties across batch boundaries. For tracing changes include thin contours, alpha, scaling and noisy borders. Avoid identifiable photos, service credentials and actual user inputs in test cases or issue reports. Read SECURITY.md before sharing security findings.

## License

Seedseek Core is available under the [MIT License](LICENSE). Cubiomes is a separate dependency. If you distribute a build containing Cubiomes, include its original copyright and license notice as well.
