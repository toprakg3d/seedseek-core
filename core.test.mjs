import {test} from 'node:test'
import assert from 'node:assert/strict'
import {analyze,inspect,preset,trace,W,H,SIZE} from './trace.ts'
import {coarseShape} from './coarse-shape.ts'
import {replayTask,score,screenBps} from './score.mjs'
import {cpuScreen,packMasks} from './gpu-screen.mjs'
import {turn90,screenPair,finalPair} from './turns.ts'
import {searchTurns} from './search.mjs'
import {bounds,packedTarget,createWorldScreen} from './gpu-world.mjs'

// A generated raster runs the same paths as a browser image without a decoder.
function raster() {
  const data=new Uint8ClampedArray(4*SIZE).fill(255)
  for(let y=64;y<192;y++)for(let x=128;x<384;x++)data.fill(0,(y*W+x)*4,(y*W+x)*4+3)
  return analyze({width:W,height:H,data},0,0,W,H)
}
test('tracing separates an outline from a filled silhouette',()=>{
  const fit=raster()
  const settings={fit:'fit',threshold:fit.threshold,sensitivity:72,line:2,inverted:false}
  const target=mode=>trace({fit,fill:fit},{...settings,mode})
  const solid=target('silhouette'), edges=target('edges')
  assert.equal(solid[128*W+256],1)
  assert.equal(edges[128*W+256],0)
  assert.equal(edges[128*W+128],1)
  assert.equal(inspect(solid).percent,'25.0')
  assert.equal(inspect(edges).warning,'')
  assert.equal(coarseShape(solid).length,8192)
})
test('scoring and CPU batch screening match the binary reference',()=>{
  const star=preset('star'),heart=preset('heart'),truth=coarseShape(star)
  const masks=[coarseShape(heart),truth]
  assert.equal(score(star,star).scoreBps,10000)
  assert.ok(score(star,heart).scoreBps<10000)
  assert.deepEqual([...cpuScreen(masks,truth)],[screenBps(masks[0],truth),10000])
  assert.equal(packMasks(masks).length,512)
  assert.throws(()=>coarseShape(preset('blank')))
  star[0]=2
  assert.throws(()=>coarseShape(star))
})
test('search filters a whole interval, retains signed precision and breaks ties by offset',()=>{
  const startSeed='-9223372036854775808'
  const delta=s=>Number(BigInt(s)-BigInt(startSeed))
  const task={startSeed,count:12,cx:0,cz:0}
  const finalTarget=preset('heart'),fastTarget=coarseShape(finalTarget)
  const alternate=preset('ring'),decoy=coarseShape(alternate)
  const refined=[]
  const found=replayTask(task,{fastTarget,finalTarget,
    makeFast:s=>delta(s)<8?decoy:fastTarget,
    makeFinal:s=>{const i=delta(s);refined.push(i);return i===9||i===11?finalTarget:alternate}
  })
  assert.deepEqual(refined,[8,9,10,11])
  assert.equal(found.seed,'-9223372036854775799')
  assert.equal(found.scoreBps,10000)
  assert.throws(()=>replayTask({...task,startSeed:'9223372036854775807'},{fastTarget,finalTarget}),RangeError)
})

test('alpha, thin contours and fit padding produce usable targets at both scales',()=>{
  const data=new Uint8ClampedArray(4*SIZE)
  for(let y=32;y<224;y++) for(let x=180;x<332;x++) data[(y*W+x)*4+3]=255
  const fit=analyze({data,width:W,height:H},64,0,384,H)
  const read=(mode,line)=>trace({fit,fill:fit},{mode,line,threshold:128,sensitivity:72,fit:'fit',inverted:false})
  const solid=read('alpha',1),thin=read('edges',1),thick=read('edges',3)
  assert.equal(fit.transparent,true)
  assert.equal(solid[128*W+256],1)
  assert.equal(thin[128*W+256],0)
  assert.equal(thin[128*W+180],1)
  assert.equal(thick[128*W+64],0)
  assert.ok(thin.every((v,i)=>v<=thick[i]))
  assert.ok(coarseShape(thick).includes(1))
  assert.equal(coarseShape(solid)[32*128+64],1)
  const ties=new Uint8Array(SIZE).map((_,i)=>i&1)
  assert.throws(()=>coarseShape(ties))
  ties[1]=0
  assert.deepEqual([...coarseShape(ties).slice(0,2)],[0,1])
})

test('portrait stitching preserves center, scale and clockwise order',()=>{
  const called=[]
  function sample(seed,x,z){
    called.push([seed,x,z])
    return Uint8Array.from({length:32},(_,i)=>i+(z>0?32:0))
  }
  const mask=turn90(sample,'-9',512,0,8)
  assert.deepEqual(called,[['-9',512,-8192],['-9',512,8192]])
  assert.deepEqual([...mask.slice(0,8)],[58,50,42,34,26,18,10,2])
  assert.deepEqual([...mask.slice(-8)],[61,53,45,37,29,21,13,5])
})

test('paired IoU and coastline scores agree with independent reference rotations',()=>{
  let state=823
  const bit=()=>Number(((state=Math.imul(state,1664525)+1013904223)>>>30)===1)
  for(const w of [8,32,128,512]){
    const size=w*w/2
    const truth=Uint8Array.from({length:size},bit)
    const compare=finalPair(truth,w)
    for(const mask of [truth,truth.slice().reverse(),new Uint8Array(size),new Uint8Array(size).fill(1),
      Uint8Array.from({length:size},bit)]){
      const flip=mask.slice().reverse()
      assert.equal(screenPair(mask,truth),Math.max(screenBps(mask,truth,w,w/2),screenBps(flip,truth,w,w/2)))
      assert.deepEqual(compare(mask),[score(mask,truth,w,w/2).scoreBps,score(flip,truth,w,w/2).scoreBps])
    }
  }
})

test('turns-v2 ranks a global top four and breaks ties by signed offset then angle',async()=>{
  const finalTarget=preset('heart'),fastTarget=coarseShape(finalTarget)
  const task={startSeed:'-6',count:12,cx:0,cz:0}
  for(const rotation of [0,90,180,270]){
    const refined=[]
    function generator(mask,width){
      const view=rotation>=180?mask.slice().reverse():mask
      return (seed,x,z)=>{
        if(width===512&&!z)refined.push(seed)
        if(BigInt(seed)<0n)return new Uint8Array(mask.length)
        if(!z)return rotation%180===0?view:new Uint8Array(mask.length)
        // At 0 degrees a deliberately tied portrait must lose to north.
        const strip=new Uint8Array(mask.length)
        if(rotation===180)return strip
        for(let row=0;row<width/2;row++)for(let col=0;col<width/2;col++)
          strip[row*width+width/4+col]=view[col*width+width-1-row-(z>0?width/2:0)]
        return strip
      }
    }
    const result=await searchTurns(task,{fastTarget,finalTarget,batchSize:3,
      makeFast:generator(fastTarget,128),makeFinal:generator(finalTarget,512)})
    assert.deepEqual(refined,['0','1','2','3'])
    assert.deepEqual(result,{seed:'0',rotation,...score(finalTarget,finalTarget)})
  }
})

test('turns-v2 rejects overflowing seeds, out-of-range portraits and cancelled work',async()=>{
  const task={startSeed:'9223372036854775807',count:1,cx:0,cz:0}
  await assert.rejects(searchTurns({...task,count:2},{}),RangeError)
  await assert.rejects(searchTurns({...task,cz:28_992_000},{}),TypeError)
  await assert.rejects(searchTurns({...task,startSeed:'-0'},{}),TypeError)
  await assert.rejects(searchTurns(task,{signal:AbortSignal.abort()}),{name:'AbortError'})
})

test('native portrait packing preserves bit order and negative layer coordinates',()=>{
  const truth=new Uint8Array(8192)
  for(const i of [0,31,32,63,64,127,128,199,4095,8191])truth[i]=1
  const packed=packedTarget(truth)
  assert.equal(packed[512],10)
  assert.deepEqual(packed.slice(0,256),packMasks([truth]))
  for(let z=0;z<128;z++)for(let x=0;x<64;x++)
    assert.equal((packed[256+z*2+(x>>>5)]>>>(x&31))&1,truth[x*128+127-z])
  for(let x=0;x<16;x++)for(let z=0;z<16;z++){
    const wide=bounds(x*256,-z*256)
    assert.equal(wide.length,11)
    assert.deepEqual(bounds(-z*256,x*256,true),wide.map(([x,z,w,h])=>[z,x,h,w]))
  }
})

// These CPU-only tests control GPU mapping order. Hardware runs also need
// real local shader sources, a WebGPU device and a trusted terrain generator.
function controlledDevice(t) {
  for(const [name,value] of Object.entries({
    GPUBufferUsage:{STORAGE:1,COPY_SRC:2,COPY_DST:4,UNIFORM:8,MAP_READ:16},GPUMapMode:{READ:1},
  })){
    const old=Object.getOwnPropertyDescriptor(globalThis,name)
    Object.defineProperty(globalThis,name,{configurable:true,value})
    t.after(()=>old?Object.defineProperty(globalThis,name,old):delete globalThis[name])
  }
  const events=[],maps=[],points=[]
  let first=0
  const device={
    lost:new Promise(()=>{}),
    limits:{maxBufferSize:1e8,maxStorageBufferBindingSize:1e8,maxComputeWorkgroupsPerDimension:4096,
      maxComputeWorkgroupSizeX:256,maxComputeWorkgroupSizeY:256,maxComputeInvocationsPerWorkgroup:256,
      maxStorageBuffersPerShaderStage:8,minUniformBufferOffsetAlignment:256,maxComputeWorkgroupStorageSize:16384},
    createShaderModule:opts=>opts,
    createComputePipelineAsync:async({compute})=>({label:compute.entryPoint,getBindGroupLayout:()=>({})}),
    createBindGroup:g=>g,
    queue:{
      writeBuffer(b,offset,data){if(b.label==='Layer arguments')first=data[0]},
      submit(){events.push('submit')},
    },
    createBuffer({label,size}){
      const data=new ArrayBuffer(size)
      let mapped=false
      return {label,
        mapAsync(){
          assert.ok(!mapped)
          mapped=true
          const point=Promise.withResolvers()
          maps.push(point)
          return point.promise
        },
        unmap(){assert.ok(mapped);mapped=false;events.push('unmap');new Uint32Array(data).fill(0)},
        getMappedRange(offset,size){assert.ok(mapped);assert.equal(offset,0);assert.equal(size,data.byteLength);return data},
        destroy(){assert.ok(!mapped||label==='Batch readback');events.push('destroy')},data,
      }
    },
    createCommandEncoder(){
      let pipeline
      return {
        beginComputePass(){return {
          setPipeline(p){pipeline=p.label},setBindGroup(){},end(){},
          dispatchWorkgroups(x,y,z){points.push([pipeline,x,y,z])},
        }},
        copyBufferToBuffer(input,from,output,to,n){
          if(input.label==='Window scores')new Uint32Array(output.data,to,n/4).fill(first)
        },
        finish(){},
      }
    },
  }
  return {device,events,maps,points}
}

test('GPU readbacks finish out of order, own their bytes and drain before disposal',async t=>{
  const {device,events,maps,points}=controlledDevice(t)
  const engine=await createWorldScreen(device,coarseShape(preset('heart')),{}, {capacity:4,slots:3})
  const runs=[0,1,2].map(i=>engine.enqueue(BigInt(i+1),4,0,0,true,i))
  await assert.rejects(engine.enqueue(99n,1,0,0,false,2),/busy/)
  await assert.rejects(engine.enqueue(99n,1,0,0,false,3),RangeError)
  assert.equal(maps.length,3)
  assert.deepEqual(points.filter(([label])=>label==='mushroomPack'),
    Array(3).fill([['mushroomPack',4,8,4],['mushroomPack',2,16,4]]).flat())
  for(const i of [2,0,1]){
    maps[i].resolve()
    assert.deepEqual([...(await runs[i])],Array(4).fill(i+1))
  }
  assert.equal(events.filter(e=>e==='unmap').length,3)
  const late=engine.enqueue(4n,4,0,0,false,0)
  engine.dispose()
  assert.ok(!events.includes('destroy'))
  maps[3].resolve()
  await assert.rejects(late,/stopped/)
  assert.ok(events.includes('destroy'))
  await assert.rejects(engine.enqueue(5n,1,0,0,false,0))
})

test('GPU disagreement fails before any subsequent batch or refinement',async()=>{
  const finalTarget=preset('heart'),fastTarget=coarseShape(finalTarget)
  let batches=0
  const gpu={slots:3,capacity:2,matchesTarget:()=>true,
    enqueue(){batches++;return new Uint32Array(2)}}
  await assert.rejects(searchTurns({startSeed:'0',count:16,cx:0,cz:0},
    {gpu,fastTarget,finalTarget,makeFast:()=>fastTarget,makeFinal:()=>assert.fail()}),/GPU score mismatch/)
  assert.equal(batches,1)
})
