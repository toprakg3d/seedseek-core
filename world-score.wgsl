// One workgroup per signed seed. Both axes are in native world order.
// The first plane is 128x64, the second 64x128, each with x at low bits.
@group(0) @binding(0) var<storage, read> masks: array<u32>;
@group(0) @binding(1) var<storage, read> reference: array<u32>;
@group(0) @binding(2) var<storage, read_write> scores: array<u32>;
override POSES: u32 = 1u;

var<workgroup> sums: array<vec4u, 64>;
var<workgroup> extras: array<vec2u, 64>;

fn bps(a: u32, b: u32) -> u32 {
    if (b == 0u) { return 0u; }
    return (10000u * a + b / 2u) / b;
}

fn fastScore(a: u32, t: u32, x: u32) -> u32 {
    if (a == 0u || a == 8192u || t == 0u || t == 8192u) { return 0u; }
    let combined = a + t - x;
    return (7u * bps(x, combined) + 3u * bps(8192u - combined, 8192u - x) + 5u) / 10u;
}

fn reduceCounts(lane: u32, counts: vec4u, extra: vec2u) {
    sums[lane] = counts;
    extras[lane] = extra;
    for (var stepSize = 32u; stepSize > 0u; stepSize /= 2u) {
        workgroupBarrier();
        if (lane < stepSize) {
            sums[lane] += sums[lane + stepSize];
            extras[lane] += extras[lane + stepSize];
        }
    }
}

// At fixed populations both rounded IoUs are monotone in the intersection.
@compute @workgroup_size(64)
fn legacy(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let id = group.x;
    var hits = vec4u(0u);
    var area = vec2u(0u);
    for (var i = lane; i < 256u; i += 64u) {
        let wide = masks[id * 256u + i];
        let t = reference[i];
        if (POSES == 4u) {
            let tall = masks[arrayLength(&masks) / 2u + id * 256u + i];
            let r = reverseBits(reference[255u - i]);
            let p = reference[256u + i];
            let pr = reverseBits(reference[511u - i]);
            hits += countOneBits(vec4u(wide, tall, wide, tall) & vec4u(t, p, r, pr));
            area += countOneBits(vec2u(wide, tall));
        } else {
            hits.x += countOneBits(wide & t);
            area.x += countOneBits(wide);
        }
    }
    reduceCounts(lane, hits, area);
    if (lane == 0u) {
        let n = extras[0];
        let x = sums[0];
        let t = reference[512u];
        let wide = fastScore(n.x, t, max(x.x, x.z));
        let tall = fastScore(n.y, t, max(x.y, x.w));
        scores[id] = max(wide, tall);
    }
}
