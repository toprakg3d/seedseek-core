// One 64-lane workgroup per candidate. Each mask has 256 packed u32 words.
// Caller dispatches exactly N workgroups and binds the same target throughout.
@group(0) @binding(0) var<storage, read> masks: array<u32>;
@group(0) @binding(1) var<storage, read> earth: array<u32>;
@group(0) @binding(2) var<storage, read_write> scores: array<u32>;

var<workgroup> sums: array<vec3<u32>, 64>;

fn roundBps(a: u32, b: u32) -> u32 {
    if (b == 0u) { return 0u; }
    return (10000u * a + b / 2u) / b;
}

@compute @workgroup_size(64)
fn main(@builtin(workgroup_id) groupId: vec3<u32>,
        @builtin(local_invocation_index) lane: u32) {
    let id = groupId.x;
    var acc = vec3<u32>(0u);
    for (var i = lane; i < 256u; i += 64u) {
        let g = masks[id * 256u + i];
        let t = earth[i];
        acc += vec3<u32>(countOneBits(g & t), countOneBits(~(g | t)), countOneBits(g));
    }
    sums[lane] = acc;
    for (var stepSize = 32u; stepSize > 0u; stepSize /= 2u) {
        workgroupBarrier();
        if (lane < stepSize) { sums[lane] += sums[lane + stepSize]; }
    }
    if (lane == 0u) {
        let total = sums[0];
        let land = roundBps(total.x, 8192u - total.y);
        let sea = roundBps(total.y, 8192u - total.x);
        let score = (7u * land + 3u * sea + 5u) / 10u;
        scores[id] = select(score, 0u, total.z == 0u || total.z == 8192u);
    }
}

// The first half of the buffer holds 0° masks, the second half 90° masks.
// Reversing both word and bit order of the target tests the opposite angles
// without storing two more masks. All four comparisons share one reduction.
var<workgroup> intersections: array<vec4u, 64>;

fn orientedScore(land: u32, area: u32, targetArea: u32) -> u32 {
    if (area == 0u || area == 8192u) { return 0u; }
    let combined = area + targetArea - land;
    let landBps = roundBps(land, combined);
    let seaBps = roundBps(8192u - combined, 8192u - land);
    return (7u * landBps + 3u * seaBps + 5u) / 10u;
}

@compute @workgroup_size(64)
fn turns(@builtin(workgroup_id) groupId: vec3u,
         @builtin(local_invocation_index) lane: u32) {
    let id = groupId.x;
    let offset = arrayLength(&masks) / 2u;
    var area = vec3u(0u);
    var land = vec4u(0u);
    for (var i = lane; i < 256u; i += 64u) {
        let wide = masks[id * 256u + i];
        let tall = masks[offset + id * 256u + i];
        let t = earth[i];
        let r = reverseBits(earth[255u - i]);
        area += countOneBits(vec3u(wide, tall, t));
        land += countOneBits(vec4u(wide, tall, wide, tall) & vec4u(t, t, r, r));
    }
    sums[lane] = area;
    intersections[lane] = land;
    for (var stepSize = 32u; stepSize > 0u; stepSize /= 2u) {
        workgroupBarrier();
        if (lane < stepSize) {
            sums[lane] += sums[lane + stepSize];
            intersections[lane] += intersections[lane + stepSize];
        }
    }
    if (lane == 0u) {
        let n = sums[0];
        let hits = intersections[0];
        let wide = max(orientedScore(hits.x,n.x,n.z), orientedScore(hits.z,n.x,n.z));
        let tall = max(orientedScore(hits.y,n.y,n.z), orientedScore(hits.w,n.y,n.z));
        scores[id] = max(wide, tall);
    }
}
