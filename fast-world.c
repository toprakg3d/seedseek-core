/* WASM reactor. One worker owns the generator, targets and scratch. */
#include "native.c"

typedef struct {
    World *world;
    int has_plane;
    /* The target grids are consumed once at bind. Thereafter each call
     * replaces this region. It is never borrowed across a JS await. */
    union {
        uint8_t bytes[FAST_N + FINAL_N];
        uint16_t scores[MAX_BATCH];
    } io;
} Worker;

int ss_simd(void) {
#ifdef __wasm_simd128__
    return 1;
#else
    return 0;
#endif
}

Worker *ss_new(void) {
    Worker *ctx = calloc(1, sizeof(*ctx));
    if (!ctx) return NULL;
    ctx->world = es_world_new();
    if (!ctx->world) { free(ctx); return NULL; }
    return ctx;
}

void ss_close(Worker *ctx) {
    if (!ctx) return;
    es_world_free(ctx->world);
    free(ctx);
}

uint8_t *ss_io(Worker *ctx) {
    return ctx ? ctx->io.bytes : NULL;
}

int ss_bind(Worker *ctx) {
    if (!ctx) return -1;
    ctx->has_plane = 0;
    return es_bind_targets(ctx->world, ctx->io.bytes, FAST_N, ctx->io.bytes + FAST_N, FINAL_N);
}

static uint64_t seed_bits(uint32_t lo, uint32_t hi) {
    return ((uint64_t)hi << 32) | lo;
}

int ss_mask(Worker *ctx, uint32_t lo, uint32_t hi, int32_t cx, int32_t cz,
            int scale, int portrait) {
    if (!ctx) return -1;
    ctx->has_plane = 0;
    return es_generate(ctx->world, seed_bits(lo, hi), cx, cz, scale, portrait,
                       ctx->io.bytes, NULL, scale == 256 ? FAST_N : FINAL_N);
}

int ss_screen(Worker *ctx, uint32_t lo, uint32_t hi, int32_t cx, int32_t cz,
              int turns, uint32_t count) {
    if (!ctx) return -1;
    ctx->has_plane = 0;
    if (count > MAX_BATCH) return -1;
    return es_screen_batch(ctx->world, seed_bits(lo, hi), cx, cz, turns, ctx->io.scores, count);
}

/* 0 north, 1 all four clockwise, 2 landscape pair, 3 portrait pair.
 * The first n slots contain overall scores for the worker hot path.
 * At offset 4 each angle has [overall, land, sea, coast] for parity tests. */
int ss_final(Worker *ctx, uint32_t lo, uint32_t hi, int32_t cx, int32_t cz, int mode) {
    if (!ctx) return -1;
    ctx->has_plane = 0;
    if (mode < 0 || mode > 3) return -1;
    uint64_t seed = seed_bits(lo, hi);
    uint16_t *fields = ctx->io.scores + 4;
    int n = mode == 0 ? 1 : mode == 1 ? 4 : 2;
    int status = mode < 2 ? es_final_scores(ctx->world, seed, cx, cz, mode, fields, n * 4)
                          : es_plane_scores(ctx->world, seed, cx, cz, mode - 2, fields, 8);
    if (status != n * 4) return -4;
    for (int i = 0; i < n; ++i) ctx->io.scores[i] = fields[i*4];
    ctx->has_plane = mode >= 2;
    return n;
}

/* A single-plane call leaves the raw native-order grid in search scratch.
 * Consume once and copy immediately, before any other operation. */
const uint8_t *ss_last_mask(Worker *ctx) {
    if (!ctx || !ctx->has_plane) return NULL;
    ctx->has_plane = 0;
    return ctx->world->search->mask;
}
