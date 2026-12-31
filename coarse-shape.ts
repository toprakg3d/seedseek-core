// Each coarse pixel represents a 4 by 4 block. Land wins ties.
const invalid=()=>new Error('Invalid campaign shape. Reload the page and try again.')
export function coarseShape(mask:Uint8Array) {
  if(!(mask instanceof Uint8Array)||mask.length!==131072)throw invalid()
  const sums=new Uint8Array(8192)
  let area=0
  for(let i=0;i<mask.length;i++){
    if(mask[i]>1)throw invalid()
    sums[((i>>11)<<7)+((i&511)>>2)]+=mask[i]
    area+=mask[i]
  }
  const fast=sums.map(n=>n>=8?1:0)
  if(area*100<mask.length||area*100>mask.length*99||!fast.includes(0)||!fast.includes(1))throw invalid()
  return fast
}
