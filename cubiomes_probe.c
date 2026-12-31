/* Earthseek v1 reference adapter. Build against your pinned Cubitect/cubiomes.
 * CLI: ./probe <signed seed> <center x> <center z> <256|64> > mask.u8
 * WASM: use -DES_MODULE and export _es_mask, _malloc and _free.
 * No filesystem writes in the adapter. Each call owns its own Generator.
 */
#include <stdint.h>
#include <stdlib.h>
#include "generator.h"

enum { WIDTH_BLOCKS = 32768, HEIGHT_BLOCKS = 16384 };
/* The caller supplies a real writable buffer with at least capacity bytes.
 * Success = byte count, failure = negative code. No header or row padding.
 */
int es_mask(uint32_t lo, uint32_t hi, int32_t cx, int32_t cz,
            int32_t scale, uint8_t *dst, uint32_t capacity)
{
    if (scale != 256 && scale != 64) return -1;
    if (cx % 256 || cz % 256) return -2;
    if (cx < -29000000 || cx > 29000000 || cz < -29000000 || cz > 29000000) return -3;
    Range r = { .scale = scale, .x = (cx-WIDTH_BLOCKS/2)/scale,
                .z = (cz-HEIGHT_BLOCKS/2)/scale, .sx = WIDTH_BLOCKS/scale,
                .sz = HEIGHT_BLOCKS/scale, .y = 0, .sy = 1 };
    const int len = r.sx * r.sz;
    if (!dst || capacity < (uint32_t)len) return -4;
    Generator *g = malloc(sizeof(*g));
    if (!g) return -5;
    setupGenerator(g, MC_1_6_4, 0);
    applySeed(g, DIM_OVERWORLD, ((uint64_t)hi << 32) | lo);
    int *cache = allocCache(g, r);
    int result = -6;
    if (!cache) goto done;
    result = -7;
    if (genBiomes(g, cache, r) != 0) goto done;
    result = -8;
    for (int i = 0; i < len; i++) {
        const int id = cache[i];
        if (!biomeExists(MC_1_6_4, id) || id == nether_wastes || id == the_end)
            goto done;
        dst[i] = (uint8_t)(id != ocean && id != frozen_ocean);
    }
    result = len;
done:
    free(cache);
    free(g);
    return result;
}

#ifndef ES_MODULE
#include <stdio.h>
#include <errno.h>
#include <inttypes.h>
#ifdef _WIN32
#include <io.h>
#include <fcntl.h>
#endif
static int decimal(const char *s, int64_t *value)
{
    const char *d = s + (s[0] == '-');
    if (*d < '0' || *d > '9' || (*d == '0' && (d[1] || d != s))) return 0;
    char *end;
    errno = 0;
    intmax_t n = strtoimax(s, &end, 10);
    if (errno || *end || n < INT64_MIN || n > INT64_MAX) return 0;
    *value = (int64_t)n;
    return 1;
}
int main(int argc, char **argv)
{
    int64_t a[4];
    if (argc != 5) { fputs("usage: probe seed cx cz scale\n", stderr); return 2; }
    for (int i = 0; i < 4; i++) {
        if (!decimal(argv[i+1], &a[i]) ||
            (i && (a[i] < INT32_MIN || a[i] > INT32_MAX))) return 2;
    }
#ifdef _WIN32
    if (_setmode(_fileno(stdout), _O_BINARY) == -1) return 3;
#endif
    uint64_t seed = (uint64_t)a[0];
    static uint8_t out[512 * 256];
    int n = es_mask((uint32_t)seed, (uint32_t)(seed >> 32),
                    (int32_t)a[1], (int32_t)a[2], (int32_t)a[3], out, sizeof(out));
    if (n <= 0) { fprintf(stderr, "es_mask: %d\n", n); return 4; }
    if (fwrite(out, 1, (size_t)n, stdout) != (size_t)n || fflush(stdout)) return 5;
    return 0;
}
#endif
