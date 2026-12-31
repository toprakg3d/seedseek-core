// Java 1.6.4 default GenLayer, after Cubitect/cubiomes e61f905 (MIT).
// Seed helpers are prepended from engine/seed64.wgsl. One dispatch per layer.
// Layer bounds are evaluated backwards from a 128x64 or 64x128 window.
struct LayerArgs {
    first: Word64,
    index: u32,
    stride: u32,
    rect: vec4i, // x, z, width, height
    parent: vec4i,
}
struct LayerSeed { salt: Word64, start: Word64 }
@group(0) @binding(0) var<uniform> args: LayerArgs;
@group(0) @binding(1) var<storage,read_write> seeds: array<LayerSeed>;
@group(0) @binding(2) var<storage,read> src: array<u32>;
@group(0) @binding(3) var<storage,read_write> dst: array<u32>;

const LAYER_COUNT = 11u;
const salts = array<u32,LAYER_COUNT>(1,2000,1,2001,2,2,2002,3,2003,4,5);
override TILE_X: u32 = 8u;
override TILE_Z: u32 = 8u;
override GATE4: bool = false;

@compute @workgroup_size(LAYER_COUNT)
fn initialize(@builtin(global_invocation_id) i: vec3u) {
    let ws = esAdd(args.first, Word64(i.z, 0u));
    let s = Word64(salts[i.x], 0u);
    let ls = esStep(esStep(esStep(s,s),s),s);
    let st = esStep(esStep(esStep(ws,ls),ls),ls);
    seeds[i.z * LAYER_COUNT + i.x] = LayerSeed(st, esStep(st, Word64(0u)));
}

// For the small moduli here, (s >> 24) mod m fits in signed 32 bits after
// reducing the signed high word. Retain esFirstInt for the full 24-bit tests.
fn draw(s: Word64, m: i32) -> u32 {
    let r = ((bitcast<i32>(s.y) % m) * 256i + i32(s.x >> 24u)) % m;
    return u32(select(r, r + m, r < 0i));
}
fn flooded(v: u32) -> u32 {
    return select(0u, 10u, v == 12u);
}
fn land16(p: vec2i, s: LayerSeed, v: u32, near: vec4u) -> u32 {
    if (v != 0u) {
        if (any(near == vec4u(0)) && draw(esChunkSeed(s.start,p.x,p.y),5)==0u) {
            return flooded(v);
        }
        return v;
    }
    if (all(near == vec4u(0))) { return 0u; }
    var cs = esChunkSeed(s.start, p.x, p.y);
    var picked = 1u;
    var inc = 0i;
    // Reservoir sampling in NW, NE, SW, SE order. Every non-ocean
    // neighbour consumes one step, even when it is the first choice.
    for (var n=0u; n<4u; n++) {
        if (near[n]!=0u) {
            inc++;
            if (inc==1i || draw(cs,inc)==0u) { picked = near[n]; }
            cs = esStep(cs,s.salt);
        }
    }
    return select(flooded(picked), picked, draw(cs,3)==0u);
}

// Zoom consumes only bits 24..25, so a wrapping low word is sufficient.
fn next32(s: u32, salt: u32) -> u32 {
    return s * (s * 1284865837u + 4150755663u) + salt;
}
fn mushroomPossible(p: vec2i, s: LayerSeed) -> bool {
    let x = bitcast<u32>(p.x);
    let z = bitcast<u32>(p.y);
    let low = next32(next32(next32(s.start.x + x,z),x),z);
    // Divisibility by four is necessary but never sufficient for mod 100.
    return (low & 0x03000000u) == 0u;
}
fn mushroom(at: u32, w: u32, p: vec2i, s: LayerSeed) -> u32 {
    let center = src[at];
    if (center != 0u || (GATE4 && !mushroomPossible(p,s))) { return center; }
    // Never read a neighbouring mushroom output, only the original Land IDs.
    if (GATE4 && draw(esChunkSeed(s.start,p.x,p.y),100) != 0u) { return 0u; }
    if ((src[at-w-1u] | src[at-w+1u] | src[at+w-1u] | src[at+w+1u]) != 0u) { return 0u; }
    if (GATE4 || draw(esChunkSeed(s.start,p.x,p.y),100) == 0u) { return 14u; }
    return 0u;
}
fn zoom(p: vec2i, s: LayerSeed, v: vec4u, fuzzy: bool) -> u32 {
    let ox = (p.x & 1i) != 0i;
    let oz = (p.y & 1i) != 0i;
    if ((!ox && !oz) || all(v == v.xxxx)) { return v.x; }
    let x = bitcast<u32>(p.x & -2i);
    let z = bitcast<u32>(p.y & -2i);
    var cs = next32(next32(next32(s.start.x+x,z),x),z);
    if (!ox) { return select(v.x,v.z,((cs>>24u)&1u)!=0u); }
    cs = next32(cs,s.salt.x);
    if (!oz) { return select(v.x,v.y,((cs>>24u)&1u)!=0u); }
    if (!fuzzy) {
        let a = u32(v.x==v.y)+u32(v.x==v.z)+u32(v.x==v.w);
        let b = u32(v.y==v.z)+u32(v.y==v.w);
        let c = u32(v.z==v.w);
        if (a>b && a>c) { return v.x; }
        if (b>a) { return v.y; }
        if (c>a) { return v.z; }
    }
    return v[(next32(cs,s.salt.x)>>24u)&3u];
}
fn value(local: vec2i, base: u32, s: LayerSeed) -> u32 {
    let p = args.rect.xy + local;
    let layer = args.index;
    if (layer == 0u) {
        let land = all(p == vec2i(0)) || draw(esChunkSeed(s.start,p.x,p.y),10)==0u;
        return u32(land);
    }
    let w = u32(args.parent.z);
    if (layer==1u || layer==3u || layer==6u || layer==8u) {
        let q = (p >> vec2u(1u)) - args.parent.xy;
        let at = base + u32(q.y)*w + u32(q.x);
        let square = vec4u(src[at],src[at+1u],src[at+w],src[at+w+1u]);
        return zoom(p,s,square,layer==1u);
    }
    let q = p - args.parent.xy;
    let at = base + u32(q.y)*w + u32(q.x);
    if (layer==10u) { return mushroom(at,w,p,s); }
    let v = src[at];
    if (layer==5u) {
        if (v==0u) { return v; }
        return select(1u,12u,draw(esChunkSeed(s.start,p.x,p.y),5)==0u);
    }
    let near = vec4u(src[at-w-1u],src[at-w+1u],src[at+w-1u],src[at+w+1u]);
    return land16(p,s,v,near);
}
@compute @workgroup_size(TILE_X,TILE_Z)
fn generate(@builtin(global_invocation_id) i: vec3u) {
    if (any(i.xy >= vec2u(args.rect.zw))) { return; }
    let base = args.stride * i.z;
    let outIndex = base + i.y * u32(args.rect.z) + i.x;
    dst[outIndex] = value(vec2i(i.xy),base,seeds[LAYER_COUNT*i.z+args.index]);
}

// The omitted biome selection maps 0 to ocean and preserves mushroom (14).
// Every other input becomes a land biome. In particular 10 becomes 12 or 5.
// Packed storage always remains in world coordinates. A 90 degree rotation of
// the image would move the aligned 4x4 anchor to the wrong corner for UB1.
fn maskOffset(id: u32) -> u32 {
    return id * 256u + select(0u, arrayLength(&dst)/2u, args.rect.z == 64i);
}
@compute @workgroup_size(64)
fn pack(@builtin(global_invocation_id) i: vec3u) {
    let base = i.z * args.stride + i.x * 32u;
    var packed = 0u;
    for (var n=0u; n<32u; n++) {
        packed |= u32(src[base + n]!=0u) << n;
    }
    dst[maskOffset(i.z)+i.x] = packed;
}

// Each workgroup owns 32 x (2,4 or 8) cells. Atomics are local to the group,
// indexed by the actual local invocation, never by subgroup lane order.
var<workgroup> words: array<atomic<u32>,8>;
var<workgroup> landTile: array<u32,340>; // 34 x (8 + 2), including Land halo

fn storeTile(group: vec3u, lane: u32, land: bool) {
    if (land) { atomicOr(&words[lane/32u], 1u << (lane%32u)); }
    workgroupBarrier();
    let rows = TILE_X*TILE_Z/32u;
    if (lane < rows) {
        let row = group.y * rows + lane;
        dst[maskOffset(group.z) + row*u32(args.rect.z)/32u + group.x] = atomicLoad(&words[lane]);
    }
}

@compute @workgroup_size(TILE_X,TILE_Z)
fn mushroomPack(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let x = group.x*32u + lane%32u;
    let z = group.y*(TILE_X*TILE_Z/32u) + lane/32u;
    let w = u32(args.parent.z);
    let at = group.z*args.stride + (z+1u)*w + x+1u;
    let p = args.rect.xy + vec2i(i32(x),i32(z));
    let v = mushroom(at,w,p,seeds[group.z*LAYER_COUNT+10u]);
    storeTile(group,lane,v!=0u);
}

// The input is the complete previous Zoom plane, with two cells of halo.
// Recreate the extra ring of Land locally. No group depends on another
// group's stores, including at the seam of adjacent 32-bit words.
@compute @workgroup_size(TILE_X,TILE_Z)
fn landPack(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let threads = TILE_X*TILE_Z;
    let rows = threads/32u;
    let wx = group.x*32u;
    let wz = group.y*rows;
    let origin = args.rect.xy + vec2i(i32(wx),i32(wz));
    let stride = u32(args.rect.z) + 4u;
    let base = group.z*args.stride + (wz+1u)*stride + wx+1u;
    let salt = seeds[group.z*LAYER_COUNT+9u];
    for (var at = lane; at < 34u*(rows+2u); at += threads) {
        let x = at%34u;
        let z = at/34u;
        let q = base + z*stride + x;
        let near = vec4u(src[q-stride-1u],src[q-stride+1u],src[q+stride-1u],src[q+stride+1u]);
        landTile[at] = land16(origin+vec2i(i32(x)-1i,i32(z)-1i),salt,src[q],near);
    }
    workgroupBarrier();
    let x = lane%32u;
    let z = lane/32u;
    let at = (z+1u)*34u + x+1u;
    var land = landTile[at]!=0u;
    let p = origin+vec2i(i32(x),i32(z));
    let s = seeds[group.z*LAYER_COUNT+10u];
    if (!land && (!GATE4 || mushroomPossible(p,s)) &&
        (landTile[at-35u] | landTile[at-33u] | landTile[at+33u] | landTile[at+35u])==0u) {
        land = draw(esChunkSeed(s.start,p.x,p.y),100)==0u;
    }
    storeTile(group,lane,land);
}
