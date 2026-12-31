// Browser-only conversion. The file never leaves the device.
export const W = 512, H = 256, SIZE = W * H
export type Preset = 'heart' | 'star' | 'ring' | 'blank'
export type Mode = 'silhouette' | 'edges' | 'alpha'
export type Fit = 'fit' | 'fill'
export type Raster = {
  original: ImageData
  tone: Uint8Array
  edge: Uint8Array
  transparent: boolean
  dark: boolean
  threshold: number
}
export type Photo = Record<Fit, Raster>
export type Settings = {
  fit: Fit
  mode: Mode
  inverted: boolean
  threshold: number
  sensitivity: number
  line: number
}

const maxBytes = 12 * 1024 * 1024
const fileError = 'Choose a still JPEG or PNG image.'
type CheckedImage = {
  type: 'image/png' | 'image/jpeg'
  width: number
  height: number
  parts: Uint8Array<ArrayBuffer>[]
}

function check(ok: boolean): asserts ok {
  if (!ok) throw new Error(fileError)
}

function validSize(w: number, h: number) {
  if (!Number.isSafeInteger(w) || !Number.isSafeInteger(h) ||
      w < 1 || h < 1 || w > 8192 || h > 8192 || w*h > 20_000_000)
    throw new Error('Use an image up to 20 megapixels and 8,192 pixels per side.')
}

function checkBytes(n: number) {
  if (n > maxBytes) throw new Error('Choose an image smaller than 12 MB.')
  check(n >= 12)
}

// PNG uses a CRC over each chunk's name and payload. No decompression is
// needed to verify integrity, image geometry or the still-image requirement.
let crcTable: Uint32Array | undefined
function chunkCRC(bytes: Uint8Array, start: number, end: number) {
  const table = crcTable ??= Uint32Array.from({length:256}, (_,c)=>{
    for(let bit=0;bit<8;bit++) c = (c>>>1) ^ ((c&1) ? 0xedb88320 : 0)
    return c
  })
  let crc = 0xffffffff
  for(let i=start;i<end;i++) crc = table[(crc^bytes[i])&255] ^ (crc>>>8)
  return (crc ^ 0xffffffff) >>> 0
}

function readPNG(data: ArrayBuffer): CheckedImage {
  const view = new DataView(data), bytes = new Uint8Array(data)
  check(bytes.length >= 33 && view.getUint32(8) === 13 && view.getUint32(12) === 0x49484452)
  const width = view.getUint32(16), height = view.getUint32(20)
  validSize(width,height)
  const depth = bytes[24], color = bytes[25]
  const depths: Record<number,number[]> = {0:[1,2,4,8,16], 2:[8,16], 3:[1,2,4,8], 4:[8,16], 6:[8,16]}
  check(!!depths[color]?.includes(depth) && !bytes[26] && !bytes[27] && bytes[28] <= 1)
  const parts = [bytes.subarray(0,8)]
  let chunks = 0, palette = 0, compressed = 0, zlib = 0
  let transparency = false, started = false, ended = false
  for (let i=8; i<=bytes.length-12;) {
    const size = view.getUint32(i), end = i+8+size
    check(++chunks <= 8192 && end+4 <= bytes.length && chunkCRC(bytes,i+4,end) === view.getUint32(end))
    const tag = String.fromCharCode(bytes[i+4],bytes[i+5],bytes[i+6],bytes[i+7])
    check(/^[A-Za-z]{4}$/.test(tag) && tag !== 'acTL' && tag !== 'fcTL' && tag !== 'fdAT')
    if (started && tag !== 'IDAT') ended = true
    let keep = true
    switch (tag) {
      case 'IHDR':
        check(i === 8)
        break
      case 'PLTE':
        check(!palette && !started && !transparency && color !== 0 && color !== 4 &&
          size > 0 && size <= 768 && !(size%3) && (color !== 3 || size/3 <= 2**depth))
        palette = size/3
        break
      case 'tRNS':
        check(!started && !transparency && ((color === 3 && size > 0 && size <= palette) ||
          (color === 0 && size === 2) || (color === 2 && size === 6)))
        transparency = true
        break
      case 'IDAT':
        check(!ended && (color !== 3 || palette > 0))
        started = true
        // The two-byte zlib header may span consecutive IDAT chunks.
        for (let j=0; j<size && compressed+j<2; j++) zlib = (zlib<<8) | bytes[i+8+j]
        compressed += size
        break
      case 'IEND':
        check(compressed >= 8 && !size && end+4 === bytes.length)
        // Deflate, window <= 32 KiB, no external dictionary and valid check bits.
        check((zlib>>>8) <= 0x78 && (zlib & 0x0f20) === 0x0800 && zlib%31 === 0)
        parts.push(bytes.subarray(i,end+4))
        return {type:'image/png',width,height,parts}
      default:
        // Skip ancillary text, compressed profiles and other metadata before
        // the decoder can expand them. Preserve orientation and color hints.
        check((bytes[i+4]&32) !== 0)
        keep = (tag === 'eXIf' && size <= 65536) || (tag === 'gAMA' && size === 4) ||
          (tag === 'cHRM' && size === 32) || (tag === 'sRGB' && size === 1)
    }
    if (keep) parts.push(bytes.subarray(i,end+4))
    i = end+4
  }
  throw new Error(fileError)
}

function readJPEG(data: ArrayBuffer): CheckedImage {
  const view = new DataView(data), bytes = new Uint8Array(data), n = bytes.length
  const parts: CheckedImage['parts'] = []
  let i = 2, start = 0, segments = 0, scans = 0
  let width = 0, height = 0, channels = 0
  while (i < n) {
    const marker = i
    check(++segments <= 4096 && bytes[i] === 255)
    while (bytes[i] === 255) i++
    const code = bytes[i++]
    if (code === 0xd9) {
      check(scans > 0 && i === n)
      parts.push(bytes.subarray(start,i))
      return {type:'image/jpeg',width,height,parts}
    }
    check(i+2 <= n)
    const length = view.getUint16(i), end = i+length
    check(length >= 2 && end <= n)
    if (code === 0xc0 || code === 0xc1 || code === 0xc2) {
      check(!channels && length >= 8 && bytes[i+2] === 8)
      height = view.getUint16(i+3)
      width = view.getUint16(i+5)
      validSize(width,height)
      channels = bytes[i+7]
      check(channels >= 1 && channels <= 4 && length === 8+3*channels)
    } else if (code === 0xda) {
      // Multiple SOS segments are common in progressive JPEG. Skip stuffed
      // bytes and restart markers inside entropy data, then resume parsing.
      const count = bytes[i+2]
      check(++scans <= 128 && count >= 1 && count <= channels && length === 6+2*count)
      i = end
      while (i < n) {
        if (bytes[i] !== 255) { i++; continue }
        let next = i+1
        while (bytes[next] === 255) next++
        if (bytes[next] !== 0 && !(bytes[next] >= 0xd0 && bytes[next] <= 0xd7)) break
        i = next+1
      }
      check(i > end)
      continue
    } else if (code === 0xfe || (code >= 0xe0 && code <= 0xef)) {
      // Keep EXIF orientation and rendering metadata. Drop JPEG comments,
      // XMP, IPTC and unrelated application payloads from the local blob.
      const exif = code === 0xe1 && length >= 8 && view.getUint32(i+2) === 0x45786966 && !view.getUint16(i+6)
      if (!exif && code !== 0xe0 && code !== 0xe2 && code !== 0xee) {
        if (start < marker) parts.push(bytes.subarray(start,marker))
        start = end
      }
    } else {
      // Huffman and quantization tables, restart interval.
      check(((code === 0xc4 || code === 0xdb) && length > 2) || (code === 0xdd && length === 4))
    }
    i = end
  }
  throw new Error(fileError)
}

function checkImage(data: ArrayBuffer): CheckedImage {
  checkBytes(data.byteLength)
  const view = new DataView(data)
  if (view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a) return readPNG(data)
  if (view.getUint16(0) === 0xffd8) return readJPEG(data)
  throw new Error(fileError)
}

export function detectFormat(data: ArrayBuffer) {
  return checkImage(data).type
}

export async function loadPhoto(file: File): Promise<Photo> {
  checkBytes(file.size)
  // A file dropped from another application can lack a specific MIME type.
  const mime = (file.type || '').split(';')[0].trim().toLowerCase()
  const jpeg = ['image/jpeg','image/jpg','image/pjpeg','image/jfif'].includes(mime)
  const png = mime === 'image/png' || mime === 'image/x-png'
  const unknown = !mime || mime === 'application/octet-stream'
  check(jpeg || png || unknown)
  const bytes = await file.arrayBuffer()
  check(bytes.byteLength === file.size)
  const {type,width,height,parts} = checkImage(bytes)
  check(unknown || (type === 'image/png' ? png : jpeg))
  const image = new Image()
  const url = URL.createObjectURL(new Blob(parts,{type}))
  try {
    image.src = url
    try { await image.decode() }
    catch { throw new Error('This image could not be decoded. Try another JPEG or PNG.') }
    const w = image.naturalWidth, h = image.naturalHeight
    validSize(w,h)
    // EXIF can swap the displayed axes.
    check((w === width && h === height) || (w === height && h === width))
    return {fit:rasterize(image,'fit'), fill:rasterize(image,'fill')}
  } finally {
    URL.revokeObjectURL(url)
    image.removeAttribute('src')
  }
}

function rasterize(image: HTMLImageElement, fit: Fit) {
  const canvas = document.createElement('canvas')
  canvas.width = W
  canvas.height = H
  const ctx = canvas.getContext('2d',{willReadFrequently:true})
  if (!ctx) throw new Error('Image editing requires a browser with canvas support.')
  const iw = image.naturalWidth, ih = image.naturalHeight
  const scale = (fit === 'fit' ? Math.min : Math.max)(W/iw,H/ih)
  const w = Math.max(1,Math.min(W,Math.round(iw*scale)))
  const h = Math.max(1,Math.min(H,Math.round(ih*scale)))
  const x = Math.floor((W-w)/2), y = Math.floor((H-h)/2)
  // Crop the source for Fill so a very narrow photo never requests an
  // oversized destination rectangle from the browser's graphics backend.
  const sw = Math.min(iw,W/scale), sh = Math.min(ih,H/scale)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(image,(iw-sw)/2,(ih-sh)/2,sw,sh,x,y,w,h)
  return analyze(ctx.getImageData(0,0,W,H),x,y,w,h)
}

// Otsu thresholding works well on both bright logos and dark pencil drawings.
function splitPoint(hist: Uint32Array) {
  let count = 0, total = 0
  for (let i=0;i<256;i++) { count += hist[i]; total += i*hist[i] }
  let a=0, sum=0, best=0, cut=127
  for(let i=0;i<255;i++) {
    a+=hist[i]; sum+=i*hist[i]
    if (a===0 || a===count) continue
    const diff=sum/a - (total-sum)/(count-a)
    const variance=a*(count-a)*diff*diff
    if(variance>best){
      best=variance
      cut=Math.round((sum/a+(total-sum)/(count-a))/2)
    }
  }
  return Math.max(1,Math.min(254,cut))
}

export function analyze(original:ImageData, x:number, y:number, w:number, h:number):Raster {
  const tone = new Uint8Array(SIZE), alpha = new Uint8Array(SIZE)
  const hist = new Uint32Array(256)
  let border=0, sum=0, holes=0
  const p = original.data
  for (let j=y;j<y+h;j++) for(let i=x;i<x+w;i++) {
    const k=j*W+i, b=k*4
    const t=(p[b]*54+p[b+1]*183+p[b+2]*19)>>8
    tone[k]=t
    alpha[k]=p[b+3]
    if (alpha[k]<128) { holes++; continue }
    hist[t]++
    if (i===x || j===y || i===x+w-1 || j===y+h-1){border++;sum+=t}
  }
  const threshold = splitPoint(hist)
  const dark = !border || sum/border>=threshold
  const transparent=holes>w*h*.01
  // Precompute a softened Sobel response so dragging the slider is cheap.
  // For opaque images, ignore padding. Transparent cutouts retain their outline.
  const smooth=new Uint8Array(SIZE)
  const left=transparent?0:x, right=transparent?W:x+w
  const top=transparent?0:y, bottom=transparent?H:y+h
  const gray=new Uint8Array(SIZE)
  for(let k=0;k<SIZE;k++) gray[k]=tone[k]*alpha[k]/255
  for(let j=top+1;j<bottom-1;j++)for(let i=left+1;i<right-1;i++){
    const k=j*W+i
    smooth[k]=(gray[k-W-1]+2*gray[k-W]+gray[k-W+1]+2*gray[k-1]+4*gray[k]+2*gray[k+1]+
      gray[k+W-1]+2*gray[k+W]+gray[k+W+1])>>4
  }
  function gradient(a:Uint8Array,k:number) {
    const gx=a[k-W+1]-a[k-W-1]+2*(a[k+1]-a[k-1])+a[k+W+1]-a[k+W-1]
    const gy=a[k+W-1]-a[k-W-1]+2*(a[k+W]-a[k-W])+a[k+W+1]-a[k-W+1]
    return Math.sqrt(gx*gx+gy*gy)
  }
  const edge = new Uint8Array(SIZE)
  for(let j=top+2;j<bottom-2;j++)for(let i=left+2;i<right-2;i++){
    const k=j*W+i
    edge[k]=Math.min(255,Math.max(gradient(smooth,k),transparent?gradient(alpha,k):0)*.5)
  }
  return {original,tone,edge,transparent,dark,threshold}
}

function thicken(mask: Uint8Array, radius:number) {
  const scratch=new Uint8Array(SIZE)
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const k=y*W+x
    for(let d=Math.max(-x,-radius);d<=Math.min(W-1-x,radius);d++){
      if(mask[k+d]) {scratch[k]=1;break}
    }
  }
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const k=y*W+x
    for(let d=Math.max(-y,-radius);d<=Math.min(H-1-y,radius);d++){
      if(scratch[k+d*W]) {mask[k]=1;break}
    }
  }
}

export function trace(source:Photo, settings:Settings) {
  const {original,tone,edge,dark} = source[settings.fit]
  const {mode,threshold,line,sensitivity}=settings
  const bitmap=new Uint8Array(SIZE)
  for(let k=0;k<SIZE;k++){
    const alpha=original.data[k*4+3]
    const solid=mode==='edges' ? edge[k] >= 1 + (100-sensitivity)*1.9 :
      mode==='alpha' ? alpha>=threshold :
        alpha>=128 && (dark ? tone[k] < threshold : tone[k]>=threshold)
    bitmap[k]=Number(solid)
  }
  if(mode==='edges' && line>1)thicken(bitmap,line-1)
  return bitmap
}

export function preset(shape:Preset) {
  const bitmap=new Uint8Array(SIZE)
  if(shape==='blank')return bitmap
  const points=Array.from({length:10},(_,i)=>{
    const t=i*Math.PI/5, r=i%2?55:114
    return [256+r*Math.sin(t),137-r*Math.cos(t)]
  })
  for(let y=0;y<H;y++)for(let x=0;x<W;x++){
    const dx=x+.5-W/2,dy=y+.5-H/2
    if(shape==='ring'){
      const d=dx*dx+dy*dy
      bitmap[y*W+x]=Number(d<=110*110 && d>=52*52)
    } else if(shape==='heart'){
      const a=dx/104, b=-(dy-11)/91
      bitmap[y*W+x]=Number((a*a+b*b-1)**3<=a*a*b*b*b)
    } else {
      let inside=false
      for(let i=0;i<10;i++){
        const [x1,y1]=points[i], [x2,y2]=points[(i+1)%10]
        if((y1>y)!==(y2>y) && x<(x2-x1)*(y-y1)/(y2-y1)+x1)inside=!inside
      }
      bitmap[y*W+x]=Number(inside)
    }
  }
  return bitmap
}

export function inspect(mask:Uint8Array) {
  let land=0, coarse=0
  for(let row=0;row<H;row+=4)for(let col=0;col<W;col+=4){
    let n=0
    for(let y=row;y<row+4;y++)for(let x=col;x<col+4;x++)n+=mask[y*W+x]
    if(n>=8)coarse++
    land+=n
  }
  const fraction=land/SIZE
  const warning=fraction<.01 ? 'Add land until it covers at least 1% of the map.' :
    fraction>.99 ? 'Erase land until the map has at least 1% water.' :
    !coarse || coarse===SIZE/16 ? 'Make the land and water shapes thicker for the first scan.' : ''
  return {percent:(100*fraction).toFixed(1),warning}
}
