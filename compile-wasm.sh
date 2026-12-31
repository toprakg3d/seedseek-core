#!/bin/sh
# Run from the package root, with Zig 0.13.0 or set ZIG=/absolute/path/to/zig
set -eu
z="${ZIG:-zig}"
v="${1:-cubiomes}"
"$z" cc -target wasm32-wasi -mexec-model=reactor -DES_MODULE -O3 -fwrapv -fno-fast-math -I"$v" \
  cubiomes_probe.c "$v/generator.c" "$v/layers.c" "$v/biomes.c" "$v/biomenoise.c" "$v/noise.c" \
  -Wl,--export=es_mask -Wl,--export=malloc -Wl,--export=free -Wl,--strip-all -lm -o world.wasm
