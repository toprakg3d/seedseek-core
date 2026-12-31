// Generate and score terrain on a caller-owned WebGPU device. Each seed
// returns one u32 score. Only the readback buffers need separate slots.
import {packMasks} from './gpu-screen.mjs'
import {screenBps} from './score.mjs'

const LAST = 10, LAYERS = LAST + 1, STRIDE = (128 + 4) * (64 + 4)
export const MAX_WORLD_BATCH = 512

// Work backwards from the requested window. Zoom needs signed floor division
// and an extra cell, while the other layers need a one-cell halo.
export function bounds(cx, cz, portrait = false) {
  const w = portrait ? 64 : 128, h = portrait ? 128 : 64
  let rect = [cx / 256 - w / 2, cz / 256 - h / 2, w, h]
  const layers = []
  for (let i = LAST; i >= 0; i--) {
    const [x, z, width, height] = layers[i] = rect
    if (width * height > STRIDE) throw new Error('Layer stride exceeded')
    rect = [1, 3, 6, 8].includes(i)
      ? [x >> 1, z >> 1, ((x + width) >> 1) - (x >> 1) + 1, ((z + height) >> 1) - (z >> 1) + 1]
      : [x - 1, z - 1, width + 2, height + 2]
  }
  return layers
}

// Rotate the target counterclockwise once. Both masks stay in world order.
export function packedTarget(truth) {
  screenBps(truth, truth)
  const data = new Uint32Array(513)
  data.set(packMasks([truth]))
  for (let z = 0; z < 64; z++) for (let x = 0; x < 128; x++) {
    const to = (127 - x) * 64 + z
    const bit = truth[z * 128 + x]
    data[256 + (to >>> 5)] |= bit << (to & 31)
    data[512] += bit
  }
  return data
}

export async function createWorldScreen(device, truth, {seed64, layers, scoring},
                                        {capacity = 256, slots = 3} = {}) {
  if (!Number.isInteger(capacity) || capacity < 1 || capacity > MAX_WORLD_BATCH ||
      ![1, 2, 3].includes(slots)) throw new RangeError('Invalid GPU capacity or slots')
  if (new Uint8Array(Uint32Array.of(1).buffer)[0] !== 1)
    throw new Error('Little-endian u32 host required')
  const packed = packedTarget(truth)
  truth = new Uint8Array(truth)
  const bytes = STRIDE * capacity * 4, {limits} = device
  if (Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize) < bytes ||
      limits.maxComputeWorkgroupsPerDimension < Math.max(capacity, 16) ||
      limits.maxComputeWorkgroupSizeX < 64 || limits.maxComputeWorkgroupSizeY < 16 ||
      limits.maxComputeInvocationsPerWorkgroup < 256 || limits.maxComputeWorkgroupStorageSize < 2048 ||
      limits.maxStorageBuffersPerShaderStage < 3) throw new Error('Insufficient WebGPU limits')

  const terrain = device.createShaderModule({code:seed64 + '\n' + layers})
  const scores = device.createShaderModule({code:scoring})
  const compile = (entryPoint, module, constants = {}) => device.createComputePipelineAsync({
    layout:'auto', compute:{module, entryPoint, constants}
  })
  const tile = {TILE_X:16, TILE_Z:16, GATE4:1}
  const [init, generate, pack, north, turns] = await Promise.all([
    compile('initialize', terrain), compile('generate', terrain, tile),
    compile('mushroomPack', terrain, tile), compile('legacy', scores), compile('legacy', scores, {POSES:4})
  ])
  const U = globalThis.GPUBufferUsage, buffers = []
  function allocate(label, size, usage) {
    const buffer = device.createBuffer({label, size, usage})
    buffers.push(buffer)
    return buffer
  }
  let closed = false, lost = false, pending = 0
  device.lost.then(() => { lost = true })
  function dispose() {
    closed = true
    if (!pending) for (const b of buffers.splice(0)) b.destroy()
  }
  try {
    const align = Math.max(256, limits.minUniformBufferOffsetAlignment)
    const args = allocate('Layer arguments', 2 * align * LAYERS, U.UNIFORM | U.COPY_DST)
    const seeds = allocate('Layer seeds', LAYERS * 16 * capacity, U.STORAGE)
    const scratch = [0, 1].map(() => allocate('Layer scratch', bytes, U.STORAGE))
    const masks = allocate('Masks', capacity * 2048, U.STORAGE)
    const target = allocate('Target', packed.byteLength, U.STORAGE | U.COPY_DST)
    const output = allocate('Window scores', capacity * 4, U.STORAGE | U.COPY_SRC)
    const ring = Array.from({length:slots}, () => ({
      busy:false, buffer:allocate('Batch readback', capacity * 4, U.MAP_READ | U.COPY_DST)
    }))
    device.queue.writeBuffer(target, 0, packed)
    const stage = (pipeline, resources, layer = 0) => ({
      pipeline, group:device.createBindGroup({
        layout:pipeline.getBindGroupLayout(0),
        entries:resources.map((buffer, binding) => ({
          binding, resource:buffer === args ? {buffer, offset:align * layer, size:48} : {buffer}
        }))
      })
    })
    const initialize = stage(init, [args, seeds])
    const views = [0, LAYERS].map(offset => ({
      layers:Array.from({length:LAST}, (_, i) => stage(generate,
        [args, seeds, scratch[1 - i % 2], scratch[i % 2]], offset + i)),
      pack:stage(pack, [args, seeds, scratch[(LAST - 1) % 2], masks], offset + LAST)
    }))
    const compare = [north, turns].map(p => stage(p, [masks, target, output]))
    const input = new Int32Array(2 * align * LAYERS / 4)
    let geometry, lastX, lastZ
    async function enqueue(first, count, cx, cz, rotate = false, slot = 0) {
      if (typeof first !== 'bigint' || first < -(1n << 63n) || !Number.isInteger(count) ||
          count < 1 || count > capacity || first + BigInt(count) > (1n << 63n) ||
          ![cx, cz].every(x => Number.isSafeInteger(x) && x % 256 === 0 && Math.abs(x) <= 29_000_000) ||
          typeof rotate !== 'boolean' || (rotate && Math.abs(cz) > 29_000_000 - 8192) ||
          !Number.isInteger(slot) || slot < 0 || slot >= slots) throw new RangeError('Invalid GPU batch')
      const entry = ring[slot], readback = entry.buffer
      if (closed || lost || entry.busy) throw new Error('GPU unavailable or busy')
      entry.busy = true
      pending++
      try {
        const moved = lastX !== cx || lastZ !== cz
        if (moved) {
          geometry = [bounds(cx, cz), bounds(cx, cz, true)]
          for (const [axis, rects] of geometry.entries()) for (const [i, rect] of rects.entries())
            input.set([0, 0, i, STRIDE, ...rect, ...(rects[i - 1] ?? rect)], (axis * LAYERS + i) * align / 4)
        }
        input[0] = Number(BigInt.asUintN(32, first))
        input[1] = Number(BigInt.asUintN(32, first >> 32n))
        // Keep the shared writes, dispatches and copy together until submit.
        device.queue.writeBuffer(args, 0, input, 0, moved ? input.length : 2)
        lastX = cx
        lastZ = cz
        const encoder = device.createCommandEncoder(), pass = encoder.beginComputePass()
        function dispatch({pipeline, group}, x, y = 1, z = 1) {
          pass.setPipeline(pipeline)
          pass.setBindGroup(0, group)
          pass.dispatchWorkgroups(x, y, z)
        }
        dispatch(initialize, 1, 1, count)
        for (let axis = 0; axis <= Number(rotate); axis++) {
          const view = views[axis], rects = geometry[axis]
          for (let i = 0; i < LAST; i++)
            dispatch(view.layers[i], Math.ceil(rects[i][2] / 16), Math.ceil(rects[i][3] / 16), count)
          dispatch(view.pack, rects[LAST][2] / 32, rects[LAST][3] / 8, count)
        }
        dispatch(compare[Number(rotate)], count)
        pass.end()
        encoder.copyBufferToBuffer(output, 0, readback, 0, count * 4)
        device.queue.submit([encoder.finish()])
        await readback.mapAsync(globalThis.GPUMapMode.READ, 0, count * 4)
        try {
          if (closed || lost) throw new Error('GPU stopped')
          return new Uint32Array(readback.getMappedRange(0, count * 4)).slice()
        } finally { readback.unmap() }
      } finally {
        entry.busy = false
        pending--
        if (closed) dispose()
      }
    }
    const matchesTarget = mask => mask.length === truth.length && truth.every((v, i) => v === mask[i])
    return {capacity, slots, matchesTarget, enqueue, dispose}
  } catch (error) { dispose(); throw error }
}
