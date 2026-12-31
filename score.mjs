// Reference only. No browser globals, Node modules, floating point scores or imports.
export const scoreVersion = 'earth-iou-coast-v1';
export const targetVersion = 'ne110-land-v1';

// For <= 512x256 masks, all intermediates are exact integers below 2^53.
// The final quotient is rounded down after adding half the denominator.
function bps(a, b) {
  return b === 0 ? 0 : Math.floor((10_000 * a + Math.floor(b / 2)) / b);
}

function overlap(guess, truth, w, h) {
  if (!Number.isInteger(w) || !Number.isInteger(h) || w < 2 || h < 2 ||
      w * h > 512 * 256 || !(guess instanceof Uint8Array) ||
      !(truth instanceof Uint8Array) || guess.length !== w*h || truth.length !== w*h)
    throw new TypeError('Invalid uint8 mask dimensions');
  let land = 0, sea = 0, a = 0, b = 0;
  for (let i=0; i < guess.length; i++) {
    const p = guess[i], q = truth[i];
    if (p > 1 || q > 1) throw new TypeError('Masks contain only 0 and 1');
    a += p; b += q;
    land += p & q;
    sea += 1 - (p | q);
  }
  if (b === 0 || b === truth.length) throw new RangeError('Target must contain land and sea');
  return {
    landIouBps: bps(land, guess.length - sea),
    seaIouBps: bps(sea, guess.length - land),
    degenerate: a === 0 || a === guess.length
  };
}

// Only in-bounds orthogonal neighbours. Never create an artificial frame.
function coast(mask, w, h) {
  const c = new Uint8Array(mask.length);
  for (let i=0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % w;
    if ((x > 0 && !mask[i-1]) || (x+1 < w && !mask[i+1]) ||
        (i >= w && !mask[i-w]) || (i+w < mask.length && !mask[i+w])) c[i] = 1;
  }
  return c;
}

function hits(from, to, w, h) {
  let count = 0, matched = 0;
  for (let i=0; i < from.length; i++) {
    if (!from[i]) continue;
    count++;
    const x = i % w, y = Math.floor(i / w);
    search: for (let z=Math.max(0,y-1); z <= Math.min(h-1,y+1); z++) {
      for (let k=Math.max(0,x-1); k <= Math.min(w-1,x+1); k++) {
        if (to[z*w+k]) { matched++; break search; }
      }
    }
  }
  return [matched,count];
}

export function screenBps(guess, truth, w=128, h=64) {
  const {landIouBps: l, seaIouBps: s, degenerate} = overlap(guess,truth,w,h);
  return degenerate ? 0 : Math.floor((7*l + 3*s + 5)/10);
}

export function score(guess, truth, w=512, h=256) {
  const stats = overlap(guess, truth, w, h);
  const a = coast(guess,w,h), b = coast(truth,w,h);
  const [m,n] = hits(a,b,w,h), [p,q] = hits(b,a,w,h);
  const coastF1Bps = bps(2*m*p,m*q+p*n);
  const scoreBps = stats.degenerate ? 0 :
    Math.floor((5*stats.landIouBps + 2*stats.seaIouBps + 3*coastF1Bps + 5)/10);
  return { scoreBps, ...stats, coastF1Bps };
}

// Replays a complete contiguous task against synchronous engine callbacks.
// Use bounded streaming top-4 in native/GPU code, never top-4 PER dispatch as winners.
// Inputs are signed decimal strings over the API, never parsed as JS Number.
export function replayTask({startSeed,count,cx,cz}, {fastTarget,finalTarget,makeFast,makeFinal}) {
  if (typeof startSeed !== 'string' || !/^(0|-?[1-9]\d{0,18})$/.test(startSeed) ||
      !Number.isSafeInteger(count) || count <= 0 || count > 65536 ||
      ![cx,cz].every(v => Number.isSafeInteger(v) && Math.abs(v) <= 29000000 && v%256 === 0))
    throw new TypeError('Invalid task');
  const first = BigInt(startSeed);
  if (first < -(1n<<63n) || first+BigInt(count) > (1n<<63n))
    throw new RangeError('Seed interval out of range');
  const finalists = [];
  for (let i=0; i < count; i++) {
    const seed = String(first+BigInt(i));
    const coarse = screenBps(makeFast(seed,cx,cz), fastTarget);
    finalists.push({seed, coarse, i});
    finalists.sort((a,b)=>b.coarse-a.coarse || a.i-b.i);
    if (finalists.length > 4) finalists.pop();
  }
  let winner;
  for (const {seed,i} of finalists) {
    const result = score(makeFinal(seed,cx,cz), finalTarget);
    if (!winner || result.scoreBps > winner.result.scoreBps ||
        (result.scoreBps === winner.result.scoreBps && i < winner.i))
      winner = {seed,i,result};
  }
  return {seed:winner.seed, ...winner.result};
}
