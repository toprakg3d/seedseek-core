// Four clockwise orientations, one top four for the whole interval.
import {score, screenBps} from './score.mjs'
import {turn90, screenPair, finalPair} from './turns.ts'

export const searchVersion = 'turns-v2'

function startOf({startSeed, count, cx, cz}) {
  if (typeof startSeed !== 'string' || !/^(?:0|-?[1-9]\d{0,18})$/.test(startSeed) ||
      !Number.isSafeInteger(count) || count < 1 || count > 65536 ||
      ![cx, cz].every(x => Number.isSafeInteger(x) && x % 256 === 0 && Math.abs(x) <= 29_000_000) ||
      Math.abs(cz) > 29_000_000 - 8192) throw new TypeError('Invalid turns-v2 task')
  const first = BigInt(startSeed)
  if (first < -(1n << 63n) || first + BigInt(count) > (1n << 63n))
    throw new RangeError('Seed interval out of range')
  return first
}

// Callers can reuse their generator's output buffer. Consume each grid immediately.
function checked(make, n) {
  if (typeof make !== 'function') throw new TypeError('Expected a mask generator')
  return (seed, x, z) => {
    const mask = make(seed, x, z)
    if (!(mask instanceof Uint8Array) || mask.length !== n) throw new TypeError('Invalid mask')
    return mask
  }
}

function insert(top, i, value) {
  if (!Number.isInteger(value) || value < 0 || value > 10000) throw new Error('Invalid coarse score')
  // Input is in interval order, so a tie always goes after an existing entry.
  let j = top.length
  while (j && top[j - 1].value < value) j--
  if (j < 4) {
    top.splice(j, 0, {i, value})
    if (top.length > 4) top.pop()
  }
}

// Native portrait grids are 256 wide. Rotate only the winning one.
function clockwise(raw) {
  const out = new Uint8Array(raw.length)
  for (let z = 0; z < 512; z++) for (let x = 0; x < 256; x++)
    out[x * 512 + 511 - z] = raw[z * 256 + x]
  return out
}

export async function searchTurns(task, {
  fastTarget, finalTarget, fastWorld, gpu,
  makeFast = fastWorld?.makeFast, makeFinal = fastWorld?.makeFinal,
  batchSize = gpu?.capacity ?? 256, signal
}) {
  const first = startOf(task), {count, cx, cz} = task
  const slots = gpu ? gpu.slots : 1
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > (gpu?.capacity ?? 65536) ||
      ![1, 2, 3].includes(slots)) throw new RangeError('Invalid batch settings')
  signal?.throwIfAborted()
  screenBps(fastTarget, fastTarget)
  screenBps(finalTarget, finalTarget, 512, 256)
  fastTarget = new Uint8Array(fastTarget)
  finalTarget = new Uint8Array(finalTarget)
  if ((fastWorld && !fastWorld.matchesTargets(fastTarget, finalTarget)) ||
      (gpu && !gpu.matchesTarget(fastTarget))) throw new Error('Engine target mismatch')

  const fast = checked(makeFast, 8192), full = checked(makeFinal, 131072)
  const top = [], pending = []
  const seedAt = i => String(first + BigInt(i))
  function reference(i) {
    const seed = seedAt(i)
    const wide = screenPair(fast(seed, cx, cz), fastTarget)
    return Math.max(wide, screenPair(turn90(fast, seed, cx, cz, 128), fastTarget))
  }
  function batch(begin, n, slot) {
    const from = first + BigInt(begin)
    if (gpu) return gpu.enqueue(from, n, cx, cz, true, slot)
    if (fastWorld) return fastWorld.screenBatch(from, n, cx, cz, true, signal)
    return Array.from({length:n}, (_, i) => reference(begin + i))
  }

  // Verify a bounded first GPU batch before filling the ring. Read back in
  // submission order, even if a later map finishes (or fails) first.
  let cursor = 0, sequence = 0, verify = !!gpu
  try {
    while (pending.length || cursor < count) {
      signal?.throwIfAborted()
      while (pending.length < (verify ? 1 : slots) && cursor < count) {
        const n = Math.min(count - cursor, batchSize, verify ? 16 : count)
        const result = Promise.resolve(batch(cursor, n, sequence++ % slots))
        result.catch(() => {}) // Rethrow in order below.
        pending.push({begin:cursor, n, result})
        cursor += n
      }
      const {begin, n, result} = pending.shift()
      const scores = await result
      signal?.throwIfAborted()
      if (scores.length !== n) throw new Error('Incorrect batch size')
      for (let j = 0; j < n; j++) {
        if (verify && scores[j] !== reference(begin + j)) throw new Error('GPU score mismatch')
        insert(top, begin + j, scores[j])
      }
      verify = false
    }
  } finally {
    if (pending.length) await Promise.allSettled(pending.map(job => job.result))
  }

  const compare = fastWorld ? undefined : finalPair(finalTarget)
  let best
  for (const {i} of top) {
    const seed = seedAt(i)
    for (let axis = 0; axis < 2; axis++) {
      signal?.throwIfAborted()
      const mask = fastWorld ? undefined : axis ? turn90(full, seed, cx, cz, 512) : full(seed, cx, cz)
      const pair = fastWorld ? fastWorld.planeScores(seed, cx, cz, !!axis) : compare(mask)
      let current
      for (let j = 0; j < 2; j++) {
        const value = pair[j], angle = axis + 2 * j
        if (!best || value > best.value || (value === best.value &&
            (i < best.i || (i === best.i && angle < best.angle)))) {
          current ??= fastWorld ? fastWorld.lastMask() : new Uint8Array(mask)
          best = {seed, i, angle, value, mask:current}
        }
      }
    }
  }
  const aligned = fastWorld && (best.angle & 1) ? clockwise(best.mask) : best.mask
  if (best.angle >= 2) aligned.reverse()
  const details = score(aligned, finalTarget)
  if (details.scoreBps !== best.value) throw new Error('Final score mismatch')
  return {seed:best.seed, rotation:best.angle * 90, ...details}
}
