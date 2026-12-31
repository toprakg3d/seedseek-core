// WebGPU coarse-mask scoring only. This module never acquires a GPU or starts work on import.
import {screenBps} from './score.mjs';
export const MAX_BATCH = 256;
const CELLS=128*64, WORDS=CELLS/32;
function validateBatch(masks, limit=MAX_BATCH) {
  if (!Array.isArray(masks) || masks.length < 1 || masks.length > limit)
    throw new RangeError('Expected a non-empty bounded mask batch');
}

export function packMasks(masks) {
  validateBatch(masks);
  const words = new Uint32Array(masks.length * WORDS);
  for (let n=0;n<masks.length;n++) {
    const a = masks[n];
    if (!(a instanceof Uint8Array) || a.length !== CELLS)
      throw new TypeError('Expected a 128x64 Uint8Array');
    for (let j=0;j<CELLS;j++) {
      if (a[j] > 1) throw new TypeError('Non-binary mask');
      words[n*WORDS+(j>>>5)] |= a[j] << (j & 31);
    }
  }
  return words;
}

// Explicit alternative, only after the user agrees to CPU mode.
export function cpuScreen(masks, truth) {
  validateBatch(masks);
  return Uint32Array.from(masks, a=>screenBps(a,truth));
}

// Supply a device held by the caller's dedicated worker and local, versioned shader source.
// No implicit retries, concurrent submissions, network calls or device ownership.
export async function createGpuScreen(device, truth, wgsl, capacity=MAX_BATCH) {
  if (!Number.isInteger(capacity) || capacity<1 || capacity>MAX_BATCH)
    throw new RangeError('Invalid capacity');
  if (new Uint8Array(Uint32Array.of(1).buffer)[0] !== 1)
    throw new Error('Little-endian u32 host required');
  const packedTruth = packMasks([truth]);
  screenBps(truth,truth); // Reject a constant target before touching the GPU.
  const module = device.createShaderModule({code:wgsl});
  const compile = entryPoint=>device.createComputePipelineAsync({
    layout:'auto',compute:{module,entryPoint}
  });
  const pipeline = await compile('main');
  const U=globalThis.GPUBufferUsage;
  const buffers=[];
  const allocate=(size,usage)=>{
    const buffer=device.createBuffer({size,usage});
    buffers.push(buffer);
    return buffer;
  };
  let busy=false, closed=false, lost=false;
  device.lost.then(()=>{ lost=true; });
  function dispose() {
    if (busy) throw new Error('Await the current batch before disposal');
    if (!closed) for (const b of buffers) b.destroy();
    closed=true;
  }
  try {
    const planeBytes=capacity*WORDS*4;
    const input=allocate(2*planeBytes,U.STORAGE|U.COPY_DST);
    const target=allocate(WORDS*4,U.STORAGE|U.COPY_DST);
    const output=allocate(capacity*4,U.STORAGE|U.COPY_SRC);
    const readback=allocate(capacity*4,U.MAP_READ|U.COPY_DST);
    device.queue.writeBuffer(target,0,packedTruth);
    const bind=p=>device.createBindGroup({
      layout:p.getBindGroupLayout(0),
      entries:[input,target,output].map((buffer,binding)=>({binding,resource:{buffer}}))
    });
    const normal={pipeline,bindings:bind(pipeline)};
    let turns;
    // Optional second plane contains 64x128 windows already rotated clockwise.
    async function run(masks, signal, portraitMasks) {
      if (busy || closed || lost) throw new Error('Screen unavailable or busy');
      signal?.throwIfAborted();
      validateBatch(masks,capacity);
      if (portraitMasks!==undefined && (!Array.isArray(portraitMasks) || portraitMasks.length!==masks.length))
        throw new RangeError('Expected one portrait mask for each wide mask');
      const n=masks.length, packed=packMasks(masks);
      const portrait=portraitMasks && packMasks(portraitMasks);
      busy=true;
      try {
        if (portrait && !turns) {
          const p=await compile('turns');
          turns={pipeline:p,bindings:bind(p)};
          signal?.throwIfAborted();
          if (lost) throw new Error('Device lost');
        }
        const active=portrait ? turns : normal;
        device.queue.writeBuffer(input,0,packed);
        if (portrait) device.queue.writeBuffer(input,planeBytes,portrait);
        const encoder=device.createCommandEncoder();
        const pass=encoder.beginComputePass();
        pass.setPipeline(active.pipeline);
        pass.setBindGroup(0,active.bindings);
        pass.dispatchWorkgroups(n);
        pass.end();
        encoder.copyBufferToBuffer(output,0,readback,0,n*4);
        device.queue.submit([encoder.finish()]);
        await readback.mapAsync(globalThis.GPUMapMode.READ,0,n*4);
        try {
          signal?.throwIfAborted();
          if (lost) throw new Error('Device lost');
          return new Uint32Array(readback.getMappedRange(0,n*4)).slice();
        } finally { readback.unmap(); }
      } finally { busy=false; }
    }
    return {run,dispose};
  } catch (error) { dispose(); throw error; }
}
