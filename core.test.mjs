import {test} from 'node:test'
import assert from 'node:assert/strict'
import {analyze,inspect,preset,trace,W,H,SIZE} from './trace.ts'
import {coarseShape} from './coarse-shape.ts'
import {replayTask,score,screenBps} from './score.mjs'
import {cpuScreen,packMasks} from './gpu-screen.mjs'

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
