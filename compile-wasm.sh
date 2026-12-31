#!/bin/sh
# From the package root: sh compile-wasm.sh [cubiomes-directory] [output-directory]
set -eu
z="${ZIG:-zig}"
v="${1:-cubiomes}"
out="${2:-.}"
[ "$("$z" version)" = 0.13.0 ] || { echo 'Use Zig 0.13.0.' >&2; exit 1; }
mkdir -p "$out"

build() {
  src="$1"
  dest="$2"
  shift 2
  "$z" cc -target wasm32-wasi -mexec-model=reactor -O3 -fwrapv -fno-fast-math -I"$v" \
    "$src" "$v/generator.c" "$v/layers.c" "$v/biomes.c" "$v/biomenoise.c" "$v/noise.c" \
    "$@" -Wl,--strip-all -lm -o "$out/$dest"
}

build cubiomes_probe.c world.wasm -DES_MODULE -Wl,--export=es_mask -Wl,--export=malloc -Wl,--export=free
for mode in scalar simd; do
  flag=-mno-simd128
  if [ "$mode" = simd ]; then flag=-msimd128; fi
  build fast-world.c "fast-$mode.wasm" -std=gnu11 "$flag" \
    -Wl,--export=ss_simd -Wl,--export=ss_new -Wl,--export=ss_close -Wl,--export=ss_io \
    -Wl,--export=ss_bind -Wl,--export=ss_mask -Wl,--export=ss_screen \
    -Wl,--export=ss_final -Wl,--export=ss_last_mask
done
