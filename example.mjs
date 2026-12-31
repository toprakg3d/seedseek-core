// Node.js 24. Run node example.mjs or supply a trusted local generator with --wasm FILE.
import {constants} from 'node:fs'
import {open} from 'node:fs/promises'
import {W,H,SIZE,analyze,trace,inspect} from './trace.ts'
import {coarseShape} from './coarse-shape.ts'
import {replayTask} from './score.mjs'
import {searchTurns} from './search.mjs'
import {createFastWorld} from './fast-world.ts'
import {createWorld} from './world.mjs'

const task = {startSeed:'0', count:8, cx:0, cz:0}

function crescent(x,y) {
  const dx = x-W/2, dy = y-H/2
  return dx*dx + dy*dy < 100**2 && (dx-48)**2 + (dy+24)**2 > 82**2
}

// Draw dark ink on white RGBA pixels. Replace this raster to try your own shape.
function makeTarget() {
  const data = new Uint8ClampedArray(SIZE*4).fill(255)
  for (let y=0; y<H; y++) for (let x=0; x<W; x++) {
    const i = (y*W+x)*4
    if (crescent(x,y)) data.fill(0,i,i+3)
  }
  const raster = analyze({width:W,height:H,data},0,0,W,H)
  return trace({fit:raster, fill:raster}, {
    fit:'fit', mode:'silhouette', threshold:raster.threshold,
    sensitivity:72, line:1, inverted:false
  })
}

// Each toy seed shifts the crescent horizontally. Seed 5 should match exactly.
function makeFinal(seed) {
  const offset = (Number(BigInt(seed) & 7n)-5)*16
  const mask = new Uint8Array(SIZE)
  for (let y=0; y<H; y++) for (let x=0; x<W; x++)
    mask[y*W+x] = Number(crescent(x-offset,y))
  return mask
}
const synthetic = {makeFinal, makeFast:seed=>coarseShape(makeFinal(seed))}

async function readModule(path) {
  // Reject URL schemes and network paths. Only execute modules you trust.
  if (!path || /^(?:[\\/]{2}|[a-z][a-z\d+.-]+:)/i.test(path)) throw new Error('Local file required')
  const flags = constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0)
  const file = await open(path,flags)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size < 8 || stat.size > 16*1024*1024) throw new Error('Invalid module size')
    const bytes = new Uint8Array(stat.size)
    for (let offset=0; offset<bytes.length;) {
      const {bytesRead} = await file.read(bytes.subarray(offset))
      if (!bytesRead) throw new Error('Incomplete file')
      offset += bytesRead
    }
    return bytes
  } finally {
    await file.close()
  }
}

const finalTarget = makeTarget()
const fastTarget = coarseShape(finalTarget)
async function search(generator, turns) {
  const options = {fastTarget, finalTarget, ...generator}
  if (generator.variant) options.fastWorld = generator
  const best = turns ? await searchTurns(task, options) : replayTask(task, options)
  console.log(JSON.stringify({
    generator:generator === synthetic ? 'synthetic' : generator.variant ?? 'wasm',
    target:{width:W, height:H, landPercent:inspect(finalTarget).percent},
    task, best
  },null,2))
}

const args = process.argv.slice(2)
const turns = args[0] === '--turns'
if (turns) args.shift()
if (!args.length) {
  await search(synthetic, turns)
} else if (args.length === 2 && (args[0] === '--wasm' || (turns && args[0] === '--fast'))) {
  try {
    const bytes = await readModule(args[1])
    const world = args[0] === '--fast'
      ? await createFastWorld(bytes,fastTarget,finalTarget) : await createWorld(bytes)
    try { await search(world, turns) }
    finally { world.close() }
  } catch {
    console.error('Check the selected engine and trusted local WASM file (up to 16 MiB).')
    process.exitCode = 1
  }
} else {
  console.error('Run node example.mjs [--turns] [--wasm FILE] or node example.mjs --turns --fast FILE')
  process.exitCode = 1
}
