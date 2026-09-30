import * as THREE from 'three';

/*
 * 可平铺的 3D 云噪声纹理（一次生成，全局共享）
 *   R: Perlin-Worley fbm   —— 云的大形
 *   G: Worley fbm (低频)    —— 侵蚀大形，形成"花椰菜"团块
 *   B: Worley fbm (高频)    —— 边缘细节
 *   A: Perlin fbm          —— 丝缕状细节(卷云、火山灰)
 */

const N = 64;
let cached = null;

function mulberry(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------- tileable gradient noise ---------- */
function makePerlin(rnd) {
  const G = 256;
  const gx = new Float32Array(G), gy = new Float32Array(G), gz = new Float32Array(G);
  for (let i = 0; i < G; i++) {
    const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, s = Math.sqrt(1 - u * u);
    gx[i] = s * Math.cos(a); gy[i] = s * Math.sin(a); gz[i] = u;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 256; i++) perm[i] = i;
  for (let i = 255; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [perm[i], perm[j]] = [perm[j], perm[i]]; }
  for (let i = 0; i < 256; i++) perm[i + 256] = perm[i];
  const fade = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  return (x, y, z, P) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const xf = x - xi, yf = y - yi, zf = z - zi;
    const u = fade(xf), v = fade(yf), w = fade(zf);
    let res = 0;
    for (let c = 0; c < 8; c++) {
      const dx = c & 1, dy = (c >> 1) & 1, dz = (c >> 2) & 1;
      const X = ((xi + dx) % P + P) % P, Y = ((yi + dy) % P + P) % P, Z = ((zi + dz) % P + P) % P;
      const h = perm[perm[perm[X] + Y] + Z];
      const d = gx[h] * (xf - dx) + gy[h] * (yf - dy) + gz[h] * (zf - dz);
      res += d * (dx ? u : 1 - u) * (dy ? v : 1 - v) * (dz ? w : 1 - w);
    }
    return res; // ~[-0.9, 0.9]
  };
}

/* ---------- tileable worley (1 - F1) ---------- */
function makeWorley(rnd, cells) {
  const pts = new Float32Array(cells * cells * cells * 3);
  for (let i = 0; i < pts.length; i++) pts[i] = rnd();
  return (x, y, z) => { // x,y,z in [0,1)
    const fx = x * cells, fy = y * cells, fz = z * cells;
    const cx = Math.floor(fx), cy = Math.floor(fy), cz = Math.floor(fz);
    let best = 9;
    for (let k = -1; k <= 1; k++) {
      const zz = cz + k, wz = ((zz % cells) + cells) % cells;
      for (let j = -1; j <= 1; j++) {
        const yy = cy + j, wy = ((yy % cells) + cells) % cells;
        for (let i = -1; i <= 1; i++) {
          const xx = cx + i, wx = ((xx % cells) + cells) % cells;
          const o = ((wz * cells + wy) * cells + wx) * 3;
          const dx = xx + pts[o] - fx, dy = yy + pts[o + 1] - fy, dz = zz + pts[o + 2] - fz;
          const d = dx * dx + dy * dy + dz * dz;
          if (d < best) best = d;
        }
      }
    }
    return 1 - Math.min(1, Math.sqrt(best));
  };
}

export function getNoiseTexture() {
  if (cached) return cached;
  const rnd = mulberry(1337);
  const perlin = makePerlin(rnd);
  const wA = [makeWorley(rnd, 3), makeWorley(rnd, 6), makeWorley(rnd, 12)];
  const wB = [makeWorley(rnd, 6), makeWorley(rnd, 12), makeWorley(rnd, 24)];
  const data = new Uint8Array(N * N * N * 4);
  const inv = 1 / N;
  let o = 0;
  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const u = x * inv, v = y * inv, w = z * inv;
        // perlin fbm (period 4, 8, 16, 32)
        let pf = 0, amp = 0.5, P = 4, norm = 0;
        for (let k = 0; k < 4; k++) {
          pf += amp * perlin(u * P, v * P, w * P, P);
          norm += amp; amp *= 0.5; P *= 2;
        }
        pf = pf / norm * 0.5 + 0.5;
        pf = Math.min(1, Math.max(0, (pf - 0.2) / 0.6));
        const wa = wA[0](u, v, w) * 0.625 + wA[1](u, v, w) * 0.25 + wA[2](u, v, w) * 0.125;
        const wb = wB[0](u, v, w) * 0.625 + wB[1](u, v, w) * 0.25 + wB[2](u, v, w) * 0.125;
        // perlin-worley: remap perlin with worley as lower bound
        const pw = Math.min(1, Math.max(0, (pf - (wa - 1)) / (1 - (wa - 1)) ));
        data[o++] = Math.round(Math.min(1, Math.max(0, pw * 1.35 - 0.35)) * 255);
        data[o++] = Math.round(wa * 255);
        data[o++] = Math.round(wb * 255);
        data[o++] = Math.round(pf * 255);
      }
    }
  }
  const tex = new THREE.Data3DTexture(data, N, N, N);
  tex.format = THREE.RGBAFormat;
  tex.type = THREE.UnsignedByteType;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = tex.wrapT = tex.wrapR = THREE.RepeatWrapping;
  tex.unpackAlignment = 1;
  tex.needsUpdate = true;
  cached = tex;
  return tex;
}
