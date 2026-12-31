// Deterministic browser + Node reference. Dedicated worker use only.
// ABI built using compile-wasm.sh. A pinned local module, never a task URL.
export async function createWorld(bytes) {
  const wasi = {
    fd_close: () => 8, fd_fdstat_get: () => 8, fd_seek: () => 8, fd_write: () => 8,
    proc_exit: code => { throw new Error('WASM exit ' + code) },
    random_get: () => 52 // no random source, no I/O required by world generation
  };
  const {instance} = await WebAssembly.instantiate(bytes, {wasi_snapshot_preview1:wasi});
  const e = instance.exports;
  e._initialize();
  const cap = 512*256;
  let ptr = e.malloc(cap);
  if (!ptr) throw new Error('WASM allocation failed');
  function mask(seed,cx,cz,scale) {
    if (!ptr) throw new Error('Disposed');
    if (typeof seed !== 'string' || !/^(?:0|-?[1-9]\d{0,18})$/.test(seed))
      throw new TypeError('Expected canonical signed seed string');
    const s = BigInt(seed);
    if (s < -(1n<<63n) || s >= 1n<<63n) throw new RangeError('i64');
    if (![cx,cz].every(v=>Number.isSafeInteger(v)&&Math.abs(v)<=29000000&&v%256===0)
        || ![64,256].includes(scale)) throw new RangeError('Window');
    const lo = Number(BigInt.asUintN(32,s)), hi = Number(BigInt.asUintN(32,s >> 32n));
    const size = e.es_mask(lo,hi,cx,cz,scale,ptr,cap);
    if (size !== (32768/scale)*(16384/scale)) throw new Error('es_mask: '+size);
    // Acquire after the call in case of memory.grow. Return owned bytes.
    return new Uint8Array(e.memory.buffer, ptr, size).slice();
  }
  return {
    makeFast: (s,x,z)=>mask(s,x,z,256),
    makeFinal:(s,x,z)=>mask(s,x,z,64),
    close(){ if (ptr) {e.free(ptr); ptr=0} }
  };
}
