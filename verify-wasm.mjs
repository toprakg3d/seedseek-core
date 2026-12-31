// Optional offline parity check. Only run against trusted local builds.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {createWorld} from './world.mjs'
import {createFastWorld} from './fast-world.ts'
import {searchTurns} from './search.mjs'
import {score, screenBps} from './score.mjs'
import {turn90} from './turns.ts'
import {preset} from './trace.ts'
import {coarseShape} from './coarse-shape.ts'

const root = process.argv[2] ?? '.'
if (/^(?:[\\/]{2}|[a-z][a-z\d+.-]+:)/i.test(root)) throw new Error('Local directory required')
const bytes = name => readFile(join(root, name + '.wasm'))
const target = preset('star'), coarse = coarseShape(target)
const ref = await createWorld(await bytes('world'))
const task = {startSeed:'-4', count:12, cx:256, cz:-512}
const targets = {fastTarget:coarse, finalTarget:target}
try {
  const expected = await searchTurns(task, {...targets, ...ref})
  assert.deepEqual([expected.seed, expected.rotation, expected.scoreBps], ['7', 90, 3992])
  for (const variant of ['scalar', 'simd']) {
    const fast = await createFastWorld(await bytes('fast-' + variant), coarse, target)
    try {
      assert.equal(fast.variant, variant)
      for (const [seed, x, z] of [['-9223372036854775808', -256, 0], ['-1', 0, 28_991_744],
                                   ['9223372036854775807', 512, -512]]) {
        const wide = ref.makeFast(seed, x, z), tall = turn90(ref.makeFast, seed, x, z, 128)
        assert.deepEqual(fast.makeFast(seed, x, z), wide)
        const screens = [wide, tall, wide.slice().reverse(), tall.slice().reverse()].map(m => screenBps(m, coarse))
        assert.equal(fast.screenBatch(BigInt(seed), 1, x, z, false)[0], screens[0])
        assert.equal(fast.screenBatch(BigInt(seed), 1, x, z, true)[0], Math.max(...screens))
        const full = ref.makeFinal(seed, x, z), portrait = turn90(ref.makeFinal, seed, x, z, 512)
        assert.deepEqual(fast.makeFinal(seed, x, z), full)
        const fields = [full, portrait, full.slice().reverse(), portrait.slice().reverse()].flatMap(mask => {
          const s = score(mask, target)
          return [s.scoreBps, s.landIouBps, s.seaIouBps, s.coastF1Bps]
        })
        assert.deepEqual([...fast.finalDetails(seed, x, z, true)], fields)
      }
      assert.deepEqual(await searchTurns(task, {...targets, fastWorld:fast, batchSize:5}), expected)
      await assert.rejects(searchTurns(task, {...targets, fastWorld:fast, finalTarget:preset('heart')}), /mismatch/)
      assert.throws(() => fast.screenBatch((1n << 63n) - 1n, 2, 0, 0, true), RangeError)
      console.log(variant, 'matches all reference vectors and turns-v2 winner')
    } finally { fast.close() }
    assert.throws(() => fast.makeFast('1', 0, 0), /Disposed/)
  }
} finally { ref.close() }
