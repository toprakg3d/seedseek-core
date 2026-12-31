// A quarter-turn of a 2:1 window needs a 1:2 world sample. The pinned
// WASM has fixed 2:1 outputs. Stitch the central half of each of two
// adjacent windows directly into the clockwise view, at the original scale.
type Make=(seed:string,x:number,z:number)=>Uint8Array
export function turn90(make:Make,seed:string,cx:number,cz:number,width:number){
  const half=width/2,aligned=new Uint8Array(width*half)
  for(const part of [0,1]){
    const src=make(seed,cx,cz+(part===0?-8192:8192))
    if(src.length!==aligned.length)throw new Error('Invalid portrait grid.')
    for(let z=0;z<half;z++){
      const i=z*width+width/4, dest=width-1-(part*half+z)
      for(let x=0;x<half;x++)aligned[x*width+dest]=src[i+x]
    }
  }
  return aligned
}

const bps=(n:number,d:number)=>d===0?0:Math.floor((10000*n+Math.floor(d/2))/d)

// Given the two populations, one intersection suffices for both IoUs.
// The opposite direction reverses every bit of the flattened binary grid.
function overlaps(mask:Uint8Array,truth:Uint8Array){
  const size=truth.length
  if(mask.length!==size)throw new Error('Mismatched search grids.')
  let a=0,b=0,forward=0,opposite=0,bits=0
  for(let i=0;i<size;i++){
    const cell=mask[i],t=truth[i]
    bits|=cell|t
    a+=cell
    b+=t
    forward+=cell&t
    opposite+=cell&truth[size-1-i]
  }
  if(bits>1||!b||b===size)throw new Error('Invalid search grid.')
  return {total:a+b,forward,opposite,empty:a===0||a===size}
}

export function screenPair(mask:Uint8Array,truth:Uint8Array) {
  const {total,forward,opposite,empty}=overlaps(mask,truth)
  if(empty)return 0
  // Both rounded IoUs are monotone in the intersection at fixed area.
  const land=Math.max(forward,opposite), n=mask.length
  return Math.floor((7*bps(land,total-land)+3*bps(n-total+land,n-land)+5)/10)
}

function coastline(mask:Uint8Array,w:number){
  const edges:number[]=[], near=new Uint8Array(mask.length)
  for(let i=0;i<mask.length;i++){
    if(!mask[i])continue
    const x=i%w
    if((x===0||mask[i-1])&&(x===w-1||mask[i+1])&&
      (i<w||mask[i-w])&&(i+w>=mask.length||mask[i+w]))continue
    edges.push(i)
    for(let r=i-w;r<=i+w;r+=w){
      if(r<0||r>=mask.length)continue
      near[r]=1
      if(x>0)near[r-1]=1
      if(x<w-1)near[r+1]=1
    }
  }
  return {edges,near}
}

// Exactly the integer formula from scoring/score.mjs. A 180° rotation
// preserves distances and edges, so each coastline only needs one pass.
export function finalPair(truth:Uint8Array,width=512){
  const n=truth.length, target=coastline(truth,width)
  return (mask:Uint8Array):[number,number]=>{
    const {total,forward,opposite,empty}=overlaps(mask,truth)
    if(empty)return [0,0]
    const guess=coastline(mask,width)
    let f=0,r=0,g=0,s=0
    for(const i of guess.edges){f+=target.near[i];r+=target.near[n-1-i]}
    for(const i of target.edges){g+=guess.near[i];s+=guess.near[n-1-i]}
    function value(land:number,a:number,b:number){
      const coast=bps(2*a*b,a*target.edges.length+b*guess.edges.length)
      return Math.floor((5*bps(land,total-land)+2*bps(n-total+land,n-land)+3*coast+5)/10)
    }
    return [value(forward,f,g),value(opposite,r,s)]
  }
}
