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
