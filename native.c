/* One stable allocation per native thread or WASM worker. The pinned adapter
 * in engine/cubiomes_probe.c remains the independent reference. */
#include "generator.h"
#include <stddef.h>
#include <stdlib.h>
#include <stdint.h>
#include <string.h>
#if defined(__wasm_simd128__)
#include <wasm_simd128.h>
#elif defined(__SSE2__) || defined(_M_X64)
#include <emmintrin.h>
#endif

enum { FAST_N = 128 * 64, FINAL_N = 512 * 256, MAX_BATCH = 65536 };
typedef struct Search Search;
typedef struct World {
    Generator g;
    Layer *coarse, *fine;
    int *cache;
    Search *search;
    int bound;
} World;

/* Only the binary projection of this exact layer graph admits the shortcuts.
 * Different graphs, and all requests for biome IDs, use genBiomes. */
static void shortcuts(World *w) {
    Generator *g = &w->g;
    if (g->mc != MC_1_6_4 || g->dim != DIM_OVERWORLD || g->flags || g->entry) return;
    Layer *l = g->ls.layers;
    if (getLayerForScale(g, 256) != l + L_BIOME_256 ||
        l[L_BIOME_256].mc != MC_1_6_4 || l[L_BIOME_256].getMap != mapBiome ||
        l[L_BIOME_256].p != l + L_MUSHROOM_256 ||
        l[L_MUSHROOM_256].mc != MC_1_6_4 || l[L_MUSHROOM_256].getMap != mapMushroom)
        return;
    w->coarse = l + L_MUSHROOM_256;
    if (getLayerForScale(g, 64) != l + L_HILLS_64 ||
        l[L_HILLS_64].mc != MC_1_6_4 || l[L_HILLS_64].getMap != mapHills ||
        l[L_HILLS_64].p != l + L_ZOOM_64 || l[L_HILLS_64].p2 != l + L_ZOOM_64_HILLS ||
        l[L_ZOOM_64].p != l + L_ZOOM_128 || l[L_ZOOM_64].getMap != mapZoom ||
        l[L_ZOOM_128].p != l + L_BIOME_256 || l[L_ZOOM_128].getMap != mapZoom)
        return;
    w->fine = l + L_ZOOM_64;
}

World *es_world_new(void) {
    World *w = calloc(1, sizeof(*w));
    if (!w) return NULL;
    setupGenerator(&w->g, MC_1_6_4, 0);
    applySeed(&w->g, DIM_OVERWORLD, 0);
    shortcuts(w);
    /* genArea reuses its caller's cache. Size it for each actual rectangle
     * and entry including the zoom halo, never just the output pixel count. */
    size_t need = w->coarse ? getMinLayerCacheSize(w->coarse, 64, 32) : 0;
    for (int portrait = 0; portrait <= 1; portrait++) {
        for (int scale = 256; scale >= 64; scale /= 4) {
            int x = (portrait ? 16384 : 32768) / scale;
            int z = (portrait ? 32768 : 16384) / scale;
            size_t n = getMinCacheSize(&w->g, scale, x, 1, z);
            if (!n) { free(w); return NULL; }
            if (n > need) need = n;
            Layer *entry = scale == 256 ? w->coarse : w->fine;
            if (entry) {
                n = getMinLayerCacheSize(entry, x, z);
                if (n > need) need = n;
            }
        }
    }
    w->cache = calloc(need, sizeof(*w->cache));
    if (!w->cache) { free(w); return NULL; }
    return w;
}

void es_world_free(World *w) {
    if (!w) return;
    free(w->search);
    free(w->cache);
    free(w);
}

static int valid_center(int32_t x, int32_t z) {
    return x % 256 == 0 && z % 256 == 0 &&
           x >= -29000000 && x <= 29000000 && z >= -29000000 && z <= 29000000;
}

static int coarse_mask(const Layer *parent, int *cache, Range r, uint8_t *mask) {
    if (genArea(parent, cache, r.x, r.z, r.sx, r.sz) != 0) return -4;
    int count = r.sx * r.sz;
    /* Intermediate 10 becomes snowy tundra or taiga. Keep mushroom islands. */
    for (int i = 0; i < count; i++) mask[i] = (uint8_t)(cache[i] != 0);
    return count;
}

int es_generate(World *w, uint64_t seed, int32_t cx, int32_t cz, int32_t scale,
                int32_t portrait, uint8_t *mask, uint8_t *ids, size_t capacity) {
    if (!w || !mask || (scale != 256 && scale != 64) ||
        (portrait != 0 && portrait != 1)) return -1;
    if (!valid_center(cx, cz)) return -2;
    int width = portrait ? 16384 : 32768, height = portrait ? 32768 : 16384;
    Range r = { .scale=scale, .x=(cx-width/2)/scale, .z=(cz-height/2)/scale,
        .sx=width/scale, .sz=height/scale, .y=0, .sy=1 };
    int count = r.sx * r.sz;
    if (capacity != (size_t)count) return -3;
    int *cache = w->cache;
    Layer *entry = scale == 256 ? w->coarse : w->fine;
    if (!ids && entry) {
        setLayerSeed(entry, seed);
        if (scale == 256) return coarse_mask(entry, cache, r, mask);
        /* Both Zoom generations still compare real IDs. MC 1.6 Hills only
         * changes land IDs, so neither Hills nor its noise parent is needed. */
        if (genArea(entry, cache, r.x, r.z, r.sx, r.sz) != 0) return -4;
        for (int i = 0; i < count; i++)
            mask[i] = (uint8_t)(cache[i] != ocean && cache[i] != frozen_ocean);
        return count;
    }
    applySeed(&w->g, DIM_OVERWORLD, seed);
    if (genBiomes(&w->g, cache, r) != 0) return -4;
    for (int i = 0; i < count; i++) {
        int id = cache[i];
        if (!biomeExists(MC_1_6_4, id) || id == nether_wastes || id == the_end)
            return -5;
        mask[i] = (uint8_t)(id != ocean && id != frozen_ocean);
        if (ids) ids[i] = (uint8_t)id;
    }
    return count;
}

/* Two complete 8192-cell grids share a 64 x 64 square at the same world
 * coordinates. Generate the remaining north and south strips in place. */
int es_coarse_pair(World *w, uint64_t seed, int32_t cx, int32_t cz,
                   uint8_t *landscape, uint8_t *portrait, size_t capacity) {
    if (!portrait || landscape == portrait) return -1;
    int count = es_generate(w, seed, cx, cz, 256, 0, landscape, NULL, capacity);
    if (count < 0) return count;
    if (!w->coarse)
        return es_generate(w, seed, cx, cz, 256, 1, portrait, NULL, capacity);

    Range strip = { .scale=256, .x=cx/256-32, .z=cz/256-64, .sx=64, .sy=1, .sz=32 };
    if (coarse_mask(w->coarse, w->cache, strip, portrait) < 0) return -4;
    for (int y = 0; y < 64; y++)
        memcpy(portrait + (32+y)*64, landscape + y*128+32, 64);
    strip.z = cz/256+32;
    if (coarse_mask(w->coarse, w->cache, strip, portrait + 96*64) < 0) return -4;
    return count;
}

/* All masks here have rows divisible by 64. Bit 0 is the western cell.
 * The same scorer is built for native, portable WASM and WASM SIMD128. */
enum { SMALL = FAST_N / 64, LARGE = FINAL_N / 64 };
typedef struct {
    uint64_t land[LARGE], coast[LARGE], near_coast[LARGE];
    uint32_t area, edges;
} Plane;

struct Search {
    uint8_t fast[FAST_N], final[FINAL_N];
    uint8_t mask[FINAL_N], portrait[FAST_N];
    uint64_t small[4][SMALL], packed[SMALL];
    uint32_t fast_area;
    Plane target[4], grid;
};

static void pack(const uint8_t *mask, uint64_t *out, int words) {
    for (int i = 0; i < words; ++i, mask += 64) {
        uint64_t word = 0;
#if defined(__wasm_simd128__)
        for (int j = 0; j < 64; j += 16) {
            v128_t v = wasm_v128_load(mask+j);
            word |= (uint64_t)wasm_i8x16_bitmask(wasm_i16x8_shl(v, 7)) << j;
        }
#elif defined(__SSE2__) || defined(_M_X64)
        for (int j = 0; j < 64; j += 16) {
            __m128i v = _mm_loadu_si128((const __m128i *)(mask+j));
            word |= (uint64_t)_mm_movemask_epi8(_mm_slli_epi16(v, 7)) << j;
        }
#elif defined(__BYTE_ORDER__) && __BYTE_ORDER__ == __ORDER_LITTLE_ENDIAN__
        for (int j = 0; j < 64; j += 8) {
            uint64_t v;
            memcpy(&v, mask+j, sizeof(v));
            word |= ((v * UINT64_C(0x0102040810204080)) >> 56) << j;
        }
#else
        for (int j = 0; j < 64; j++) word |= (uint64_t)mask[j] << j;
#endif
        out[i] = word;
    }
}

static uint32_t hits(const uint64_t *a, const uint64_t *b, int words) {
    uint32_t sum = 0;
#if defined(__wasm_simd128__)
    /* At most 1024 pairs x 16 set bits per lane. */
    v128_t total = wasm_i16x8_splat(0);
    for (int i = 0; i < words; i += 2) {
        v128_t bits = wasm_v128_and(wasm_v128_load(a+i), wasm_v128_load(b+i));
        total = wasm_i16x8_add(total, wasm_u16x8_extadd_pairwise_u8x16(wasm_i8x16_popcnt(bits)));
    }
    uint16_t lanes[8];
    wasm_v128_store(lanes, total);
    for (int i = 0; i < 8; i++) sum += lanes[i];
#else
    for (int i = 0; i < words; ++i) {
        uint64_t x = a[i] & b[i];
#if defined(__GNUC__) || defined(__clang__)
        sum += (uint32_t)__builtin_popcountll(x);
#else
        /* No dependency on optional hardware POPCNT in the portable build. */
        x -= (x >> 1) & UINT64_C(0x5555555555555555);
        x = (x & UINT64_C(0x3333333333333333)) + ((x >> 2) & UINT64_C(0x3333333333333333));
        x = (x + (x >> 4)) & UINT64_C(0x0f0f0f0f0f0f0f0f);
        sum += (uint32_t)((x * UINT64_C(0x0101010101010101)) >> 56);
#endif
    }
#endif
    return sum;
}

static void outlines(Plane *p, int stride) {
    const uint64_t *land = p->land;
    p->area = hits(land, land, LARGE);
    for (int row = 0; row < LARGE; row += stride) {
        for (int x = 0; x < stride; x++) {
            int i = row + x;
            uint64_t v = land[i];
            /* A missing neighbour cannot make an edge. */
            uint64_t west = (v << 1) | (x ? land[i-1] >> 63 : 1);
            uint64_t east = (v >> 1) | ((x+1 < stride ? land[i+1] : UINT64_C(1)) << 63);
            uint64_t north = row ? land[i-stride] : UINT64_MAX;
            uint64_t south = i+stride < LARGE ? land[i+stride] : UINT64_MAX;
            p->coast[i] = v & ~(west & east & north & south);
        }
    }
    p->edges = hits(p->coast, p->coast, LARGE);
    for (int row = 0; row < LARGE; row += stride) {
        uint64_t prev = 0;
        for (int x = 0; x < stride; x++) {
            int i = row + x;
            /* 3 x 3 dilation. Carry only within this row. */
            uint64_t v = p->coast[i];
            if (row) v |= p->coast[i-stride];
            if (i+stride < LARGE) v |= p->coast[i+stride];
            p->near_coast[i] = v | (v << 1) | (v >> 1) | (prev >> 63);
            if (x) p->near_coast[i-1] |= v << 63;
            prev = v;
        }
    }
}

/* Index the target in the raw world plane. For a clockwise 90-degree
 * published candidate the stored target turns counterclockwise. */
static void inverse(const uint8_t *src, uint8_t *dst, int w, int h, int turn) {
    for (int y = 0; y < h; y++) {
        for (int x = 0; x < w; x++) {
            int i = y*w+x;
            int j = turn == 1 ? (w-1-x)*h+y : turn == 2 ? w*h-1-i : x*h+h-1-y;
            dst[j] = src[i];
        }
    }
}

static int mixed(const uint8_t *mask, size_t n) {
    uint8_t invalid = 0;
    size_t area = 0;
    for (size_t i = 0; i < n; i++) {
        invalid |= mask[i];
        area += mask[i];
    }
    return invalid == 1 && area < n;
}

int es_bind_targets(World *w, const uint8_t *fast, size_t nf, const uint8_t *final, size_t n) {
    if (!w) return -1;
    w->bound = 0;
    if (!fast || !final || n != FINAL_N || nf != FAST_N) return -1;
    Search *s = w->search;
    if (s && !memcmp(s->fast, fast, nf) && !memcmp(s->final, final, n)) {
        w->bound = 1;
        return 0;
    }
    if (!mixed(fast, nf) || !mixed(final, n)) return -2;
    if (!s) {
        s = calloc(1, sizeof(*s));
        if (!s) return -6;
        w->search = s;
    }
    memcpy(s->fast, fast, nf);
    memcpy(s->final, final, n);
    for (int t = 0; t < 4; ++t) {
        if (t) inverse(fast, s->mask, 128, 64, t);
        pack(t ? s->mask : fast, s->small[t], SMALL);
        if (t) inverse(final, s->mask, 512, 256, t);
        pack(t ? s->mask : final, s->target[t].land, LARGE);
        outlines(&s->target[t], t & 1 ? 4 : 8);
    }
    s->fast_area = hits(s->small[0], s->small[0], SMALL);
    w->bound = 1;
    return 0;
}

static uint16_t ratio(uint64_t n, uint64_t d) {
    return (uint16_t)(d ? (10000*n + d/2) / d : 0);
}

static uint16_t screen(Search *s, const uint8_t *mask, int axis, int both) {
    pack(mask, s->packed, SMALL);
    uint32_t area = hits(s->packed, s->packed, SMALL);
    if (!area || area == FAST_N) return 0;
    uint32_t land = hits(s->packed, s->small[axis], SMALL);
    /* For fixed areas both IoUs are nondecreasing with intersection. */
    if (both) {
        uint32_t other = hits(s->packed, s->small[axis+2], SMALL);
        if (other > land) land = other;
    }
    uint32_t combined = area + s->fast_area - land;
    return (uint16_t)((7 * ratio(land, combined) +
                      3 * ratio(FAST_N - combined, FAST_N - land) + 5) / 10);
}

int es_screen_batch(World *w, uint64_t first, int32_t cx, int32_t cz, int turns,
                    uint16_t *scores, size_t count) {
    if (!w || !w->bound || !scores || count == 0 || count > MAX_BATCH ||
        (turns != 0 && turns != 1) || !valid_center(cx, cz)) return -1;
    if (first <= INT64_MAX && first > (uint64_t)INT64_MAX - (count-1)) return -2;
    Search *s = w->search;
    for (size_t i = 0; i < count; i++) {
        uint64_t seed = first + i;
        int n = turns ? es_coarse_pair(w, seed, cx, cz, s->mask, s->portrait, FAST_N)
                      : es_generate(w, seed, cx, cz, 256, 0, s->mask, NULL, FAST_N);
        if (n != FAST_N) return -4;
        uint16_t best = screen(s, s->mask, 0, turns);
        if (turns) {
            uint16_t alternate = screen(s, s->portrait, 1, 1);
            if (alternate > best) best = alternate;
        }
        scores[i] = best;
    }
    return (int)count;
}

/* Four consecutive u16 fields per angle: overall, land, sea, coastline. */
static void compare(const Plane *p, const Plane *t, uint16_t *out) {
    uint32_t land = hits(p->land, t->land, LARGE);
    uint32_t combined = p->area + t->area - land;
    uint64_t m = hits(p->coast, t->near_coast, LARGE);
    uint64_t q = hits(t->coast, p->near_coast, LARGE);
    out[1] = ratio(land, combined);
    out[2] = ratio(FINAL_N - combined, FINAL_N - land);
    out[3] = ratio(2*m*q, m*t->edges + q*p->edges);
    out[0] = p->area == 0 || p->area == FINAL_N ? 0
             : (uint16_t)((5*out[1] + 2*out[2] + 3*out[3] + 5) / 10);
}

static int score_axis(World *w, uint64_t seed, int32_t cx, int32_t cz, int portrait,
                      uint16_t *forward, uint16_t *opposite) {
    Search *s = w->search;
    int n = es_generate(w, seed, cx, cz, 64, portrait, s->mask, NULL, FINAL_N);
    if (n != FINAL_N) return -4;
    pack(s->mask, s->grid.land, LARGE);
    outlines(&s->grid, portrait ? 4 : 8);
    compare(&s->grid, &s->target[portrait], forward);
    if (opposite) compare(&s->grid, &s->target[portrait+2], opposite);
    return 0;
}

int es_plane_scores(World *w, uint64_t seed, int32_t cx, int32_t cz, int portrait,
                    uint16_t *out, size_t capacity) {
    if (!w || !w->bound || !out || capacity != 8 || (portrait != 0 && portrait != 1)) return -1;
    if (score_axis(w, seed, cx, cz, portrait, out, out+4)) return -4;
    return 8;
}

int es_final_scores(World *w, uint64_t seed, int32_t cx, int32_t cz, int turns,
                    uint16_t *out, size_t capacity) {
    if (!w || !w->bound || !out || (turns != 0 && turns != 1) ||
        capacity != (size_t)(turns ? 16 : 4)) return -1;
    if (score_axis(w, seed, cx, cz, 0, out, turns ? out+8 : NULL)) return -4;
    if (turns && score_axis(w, seed, cx, cz, 1, out+4, out+12)) return -4;
    return (int)capacity;
}
