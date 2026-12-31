// Earthseek • GenLayer primitives, not a complete terrain kernel.
// Encoding: .x = low 32, .y = high 32. All operations wrap at 64 bits.
// The seed arithmetic follows Cubitect/cubiomes rng.h, legacy MC Seed Helpers.
alias Word64 = vec2<u32>;

fn esAdd(a: Word64, b: Word64) -> Word64 {
    let low = a.x + b.x;
    let carry = select(0u, 1u, low < a.x);
    return Word64(low, a.y + b.y + carry);
}
fn esFromCoord(x: i32) -> Word64 {
    return Word64(bitcast<u32>(x), select(0u, 0xffffffffu, x < 0));
}
fn esMul(a: Word64, b: Word64) -> Word64 {
    let a0 = a.x & 65535u;
    let a1 = a.x >> 16u;
    let b0 = b.x & 65535u;
    let b1 = b.x >> 16u;
    let cross1 = a1 * b0 + ((a0 * b0) >> 16u);
    let cross2 = a0 * b1 + (cross1 & 65535u);
    let high = a1 * b1 + (cross1 >> 16u) + (cross2 >> 16u);
    return Word64(a.x * b.x, high + a.x * b.y + a.y * b.x);
}
fn esStep(s: Word64, salt: Word64) -> Word64 {
    let a = Word64(0x4c957f2du, 0x5851f42du);
    let b = Word64(0xf767814fu, 0x14057b7eu);
    return esAdd(esMul(s, esAdd(esMul(s, a), b)), salt);
}
// Return floorMod(signed64(s) >> 24, bound), for 1 <= bound <= 2^24.
// Process the signed top byte, then the four remaining unsigned bytes.
fn esFirstInt(s: Word64, bound: u32) -> u32 {
    let top = bitcast<i32>(s.y) >> 24u;
    let m = i32(bound);
    var r = u32(((top % m) + m) % m);
    r = ((r << 8u) | ((s.y >> 16u) & 255u)) % bound;
    r = ((r << 8u) | ((s.y >> 8u) & 255u)) % bound;
    r = ((r << 8u) | (s.y & 255u)) % bound;
    return ((r << 8u) | (s.x >> 24u)) % bound;
}
fn esChunkSeed(layerStartSeed: Word64, x: i32, z: i32) -> Word64 {
    var s = esAdd(layerStartSeed, esFromCoord(x));
    s = esStep(s, esFromCoord(z));
    s = esStep(s, esFromCoord(x));
    return esStep(s, esFromCoord(z));
}
