type Variant = 'scalar' | 'simd'
type Exports = WebAssembly.Exports & {
  memory: WebAssembly.Memory
  _initialize(): void
  ss_simd(): number
  ss_new(): number
  ss_close(ctx: number): void
  ss_io(ctx: number): number
  ss_bind(ctx: number): number
  ss_mask(ctx: number, lo: number, hi: number, x: number, z: number, scale: number, portrait: number): number
  ss_screen(ctx: number, lo: number, hi: number, x: number, z: number, turns: number, count: number): number
  ss_final(ctx: number, lo: number, hi: number, x: number, z: number, mode: number): number
  ss_last_mask(ctx: number): number
}

const FAST = 128 * 64
const FINAL = 512 * 256
const MIN = -(1n << 63n)
const LIMIT = 1n << 63n
const littleEndian = new Uint8Array(Uint16Array.of(1).buffer)[0] === 1

function parseSeed(seed: string) {
  if (typeof seed !== 'string' || !/^(?:0|-?[1-9]\d{0,18})$/.test(seed)) {
    throw new TypeError('Expected a canonical signed seed.')
  }
  const value = BigInt(seed)
  if (value < MIN || value >= LIMIT) throw new RangeError('Seed outside signed 64-bit range.')
  return value
}

function lo(value: bigint) { return Number(BigInt.asUintN(32, value)) }
function hi(value: bigint) { return Number(BigInt.asUintN(32, value >> 32n)) }

function checkCenter(x: number, z: number, flag: boolean) {
  if (!Number.isSafeInteger(x) || !Number.isSafeInteger(z) || Math.abs(x) > 29_000_000 ||
      Math.abs(z) > 29_000_000 || x % 256 || z % 256 || typeof flag !== 'boolean') {
    throw new RangeError('Invalid world window.')
  }
}

// Pass trusted local bytes. Each worker owns its reactor and scratch.
export async function createFastWorld(bytes: Uint8Array, fast: Uint8Array, final: Uint8Array) {
  if (!(fast instanceof Uint8Array) || fast.length !== FAST ||
      !(final instanceof Uint8Array) || final.length !== FINAL) {
    throw new RangeError('Incorrect target size.')
  }
  // These snapshots also prevent an async caller from changing the target during binding.
  fast = new Uint8Array(fast)
  final = new Uint8Array(final)
  const wasi = {
    fd_close: () => 8, fd_fdstat_get: () => 8, fd_seek: () => 8, fd_write: () => 8,
    proc_exit: (code: number) => { throw new Error('WASM exit ' + code) },
    random_get: () => 52,
  }
  const { instance } = await WebAssembly.instantiate(new Uint8Array(bytes), { wasi_snapshot_preview1: wasi })
  const e = instance.exports as Exports
  e._initialize()
  const variant: Variant = e.ss_simd() ? 'simd' : 'scalar'
  let hasPlane = false
  let ctx = e.ss_new()
  if (!ctx) throw new Error('WASM allocation failed.')
  let ptr: number
  try {
    ptr = e.ss_io(ctx) >>> 0
    if (!ptr || (ptr & 1)) throw new Error('Invalid WASM transfer buffer.')
    const input = new Uint8Array(e.memory.buffer, ptr, FAST + FINAL)
    input.set(fast)
    input.set(final, FAST)
    if (e.ss_bind(ctx) !== 0) throw new Error('Invalid WASM target or allocation failure.')
  } catch (err) {
    e.ss_close(ctx)
    throw err
  }

  // A numeric address stays stable across memory.grow. Its JS view does not.
  // Copy only the requested output. No view into the reactor escapes a call.
  function readScores(actual: number, expected: number, details = false) {
    if (actual !== expected) throw new Error('WASM score failed: ' + actual)
    const offset = details ? ptr + 8 : ptr
    const n = details ? expected * 4 : expected
    const out = new Uint16Array(n)
    if (littleEndian) {
      out.set(new Uint16Array(e.memory.buffer, offset, n))
    } else {
      const view = new DataView(e.memory.buffer, offset, n * 2)
      for (let i = 0; i < n; i++) out[i] = view.getUint16(i * 2, true)
    }
    for (const value of out) if (value > 10000) throw new Error('Invalid WASM score.')
    return out
  }

  function make(seed: string, x: number, z: number, portrait: boolean, scale: number) {
    hasPlane = false
    if (!ctx) throw new Error('Disposed')
    checkCenter(x, z, portrait)
    const value = parseSeed(seed)
    const n = e.ss_mask(ctx, lo(value), hi(value), x, z, scale, Number(portrait))
    if (n !== (scale === 256 ? FAST : FINAL)) throw new Error('WASM mask failed: ' + n)
    return new Uint8Array(e.memory.buffer, ptr, n).slice()
  }

  // The caller schedules one synchronous microbatch per pause/stop checkpoint.
  // The optional signal prevents submission of work already cancelled.
  function screenBatch(first: bigint, count: number, x: number, z: number, turns: boolean, signal?: AbortSignal) {
    hasPlane = false
    if (!ctx) throw new Error('Disposed')
    signal?.throwIfAborted()
    checkCenter(x, z, turns)
    if (typeof first !== 'bigint' || !Number.isSafeInteger(count) || count < 1 || count > 65536 ||
        first < MIN || first + BigInt(count) > LIMIT) throw new RangeError('Invalid seed batch.')
    return readScores(e.ss_screen(ctx, lo(first), hi(first), x, z, Number(turns), count), count)
  }

  function compare(seed: string, x: number, z: number, flag: boolean, plane: boolean, details = false) {
    hasPlane = false
    if (!ctx) throw new Error('Disposed')
    checkCenter(x, z, flag)
    const value = parseSeed(seed)
    const mode = (plane ? 2 : 0) + Number(flag)
    const n = e.ss_final(ctx, lo(value), hi(value), x, z, mode)
    const scores = readScores(n, plane ? 2 : flag ? 4 : 1, details)
    hasPlane = plane
    return scores
  }

  function lastMask() {
    if (!ctx) throw new Error('Disposed')
    if (!hasPlane) throw new Error('No pending score plane.')
    hasPlane = false
    const start = e.ss_last_mask(ctx) >>> 0
    if (!start) throw new Error('Missing WASM score plane.')
    return new Uint8Array(e.memory.buffer, start, FINAL).slice()
  }

  return {
    variant,
    matchesTargets(coarse: Uint8Array, full: Uint8Array) {
      return coarse.length === FAST && full.length === FINAL &&
        fast.every((v, i) => v === coarse[i]) && final.every((v, i) => v === full[i])
    },
    makeFast: (seed: string, x: number, z: number, portrait = false) => make(seed, x, z, portrait, 256),
    makeFinal: (seed: string, x: number, z: number, portrait = false) => make(seed, x, z, portrait, 64),
    screenBatch,
    lastMask,
    finalScores: (seed: string, x: number, z: number, turns: boolean) => compare(seed, x, z, turns, false),
    planeScores: (seed: string, x: number, z: number, portrait: boolean) => compare(seed, x, z, portrait, true),
    // Per angle, [overall, land IoU, sea IoU, coast F1]. Used for independent parity checks.
    finalDetails: (seed: string, x: number, z: number, turns: boolean) => compare(seed, x, z, turns, false, true),
    close() {
      if (ctx) {
        hasPlane = false
        e.ss_close(ctx)
        ctx = 0
      }
    },
  }
}

export type FastWorld = Awaited<ReturnType<typeof createFastWorld>>
