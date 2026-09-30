import * as THREE from 'three';

/* ---------------- textures ---------------- */

export function softTexture(size = 128) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,255,255,0.55)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(c);
}

let _seed = 7;
function srand() {
  _seed = (_seed * 16807) % 2147483647;
  return _seed / 2147483647;
}

/** fluffy irregular puff for clouds */
export function puffTexture(size = 256, blobs = 18) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < blobs; i++) {
    const a = srand() * Math.PI * 2;
    const d = srand() * size * 0.17;
    const x = size / 2 + Math.cos(a) * d;
    const y = size / 2 + Math.sin(a) * d;
    const r = size * (0.1 + srand() * 0.17);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.45)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 7);
    ctx.fill();
  }
  return new THREE.CanvasTexture(c);
}

/** '+' / '−' glyph texture */
export function glyphTexture(char, color = '#ffcf7f', size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.strokeStyle = color;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(size / 2, size / 2, size / 2 - 4, 0, 7);
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = `700 ${size * 0.62}px Arial`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(char, size / 2, size / 2 + size * 0.03);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/* ---------------- text label sprite ---------------- */

export function makeTextSprite(text, opts = {}) {
  const {
    fontSize = 34, pad = 16, worldH = 2.4,
    fg = '#eaf2ff', bg = 'rgba(10,16,30,0.8)', stroke = 'rgba(150,190,255,0.45)',
  } = opts;
  const font = `600 ${fontSize}px "PingFang SC","Microsoft YaHei",sans-serif`;
  const mctx = document.createElement('canvas').getContext('2d');
  mctx.font = font;
  const tw = Math.ceil(mctx.measureText(text).width);
  const w = tw + pad * 2, h = fontSize + pad * 2;
  const dpr = 2;
  const c = document.createElement('canvas');
  c.width = w * dpr; c.height = h * dpr;
  const ctx = c.getContext('2d');
  ctx.scale(dpr, dpr);
  const r = 10;
  ctx.beginPath();
  ctx.roundRect(1, 1, w - 2, h - 2, r);
  ctx.fillStyle = bg;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.font = font;
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 1);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false });
  const sp = new THREE.Sprite(mat);
  sp.renderOrder = 999;
  sp.scale.set(worldH * w / h, worldH, 1);
  return sp;
}

/* ---------------- gradient sky dome ---------------- */

export function makeSky(topColor, bottomColor, { radius = 600, exponent = 0.9 } = {}) {
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTop: { value: new THREE.Color(topColor) },
      uBottom: { value: new THREE.Color(bottomColor) },
      uFlash: { value: 0 },
      uExp: { value: exponent },
    },
    vertexShader: `
      varying vec3 vWorld;
      void main() {
        vWorld = (modelMatrix * vec4(position, 1.0)).xyz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uTop, uBottom;
      uniform float uFlash, uExp;
      varying vec3 vWorld;
      void main() {
        float h = clamp(normalize(vWorld).y * 0.5 + 0.5, 0.0, 1.0);
        vec3 col = mix(uBottom, uTop, pow(h, uExp));
        col += uFlash * vec3(0.75, 0.82, 1.0);
        gl_FragColor = vec4(col, 1.0);
      }`,
    side: THREE.BackSide,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 32, 20), mat);
  mesh.renderOrder = -10;
  return mesh;
}

/* ---------------- point cloud with per-point size / color / alpha / rotation ---------------- */

export class PointCloud {
  constructor(count, texture, { blending = THREE.NormalBlending, depthTest = true } = {}) {
    this.count = count;
    this.pos = new Float32Array(count * 3);
    this.size = new Float32Array(count);
    this.col = new Float32Array(count * 3);
    this.alpha = new Float32Array(count);
    this.rot = new Float32Array(count);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1));
    geo.setAttribute('aRot', new THREE.BufferAttribute(this.rot, 1));
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: texture },
        uScale: { value: 600 },
      },
      vertexShader: `
        attribute float aSize;
        attribute vec3 aColor;
        attribute float aAlpha;
        attribute float aRot;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vRot;
        uniform float uScale;
        void main() {
          vColor = aColor;
          vAlpha = aAlpha;
          vRot = aRot;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * (uScale / -mv.z);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;
        varying float vRot;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float c = cos(vRot), s = sin(vRot);
          uv = vec2(c * uv.x - s * uv.y, s * uv.x + c * uv.y) + 0.5;
          vec4 tex = texture2D(uMap, uv);
          float a = tex.a * vAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor * tex.rgb, a);
        }`,
      transparent: true,
      depthWrite: false,
      depthTest,
      blending,
    });
    this.points = new THREE.Points(geo, this.mat);
    this.points.frustumCulled = false;
  }

  set(i, x, y, z, size, r, g, b, alpha, rot = 0) {
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z;
    this.size[i] = size;
    this.col[i * 3] = r; this.col[i * 3 + 1] = g; this.col[i * 3 + 2] = b;
    this.alpha[i] = alpha;
    this.rot[i] = rot;
  }

  setColor(i, color) {
    this.col[i * 3] = color.r; this.col[i * 3 + 1] = color.g; this.col[i * 3 + 2] = color.b;
  }

  commit() {
    for (const k of ['position', 'aSize', 'aColor', 'aAlpha', 'aRot']) {
      this.geo.attributes[k].needsUpdate = true;
    }
  }
}

/* ---------------- misc ---------------- */

export function makeArrow(color = 0x9fd4ff, len = 2.2) {
  const g = new THREE.Group();
  const mat = new THREE.MeshBasicMaterial({
    color, transparent: true, opacity: 0.55,
    blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.07, len * 0.72, 8), mat);
  shaft.position.y = len * 0.36;
  const head = new THREE.Mesh(new THREE.ConeGeometry(0.22, len * 0.28, 10), mat);
  head.position.y = len * 0.86;
  g.add(shaft, head);
  g.userData.mat = mat;
  return g;
}

export const rand = (a, b) => a + Math.random() * (b - a);
export const clamp01 = (v) => Math.min(1, Math.max(0, v));
export const easeOut = (t) => 1 - Math.pow(1 - clamp01(t), 3);

/* ---------------- dynamic (updatable) label ---------------- */

export function makeDynLabel(opts = {}) {
  const {
    fontSize = 30, worldH = 2.4, width = 460, lines = 1,
    fg = '#eaf2ff', bg = 'rgba(10,16,30,0.72)', stroke = 'rgba(150,190,255,0.45)',
  } = opts;
  const pad = 14;
  const lh = fontSize * 1.3;
  const w = width, h = lh * lines + pad * 2;
  const dpr = 2;
  const c = document.createElement('canvas');
  c.width = w * dpr; c.height = h * dpr;
  const ctx = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false, fog: false });
  const sp = new THREE.Sprite(mat);
  sp.renderOrder = 1000;
  sp.scale.set(worldH * w / h, worldH, 1);
  let last = '';
  sp.userData.set = (text, color = fg) => {
    const key = text + color;
    if (key === last) return;
    last = key;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.beginPath();
    ctx.roundRect(1, 1, w - 2, h - 2, 10);
    ctx.fillStyle = bg; ctx.fill();
    ctx.strokeStyle = stroke; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.font = `600 ${fontSize}px "PingFang SC","Microsoft YaHei",sans-serif`;
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const ls = String(text).split('\n');
    ls.forEach((t, i) => ctx.fillText(t, w / 2, pad + lh * (i + 0.5) + 1));
    tex.needsUpdate = true;
  };
  return sp;
}

/* ---------------- procedural farmland ground ---------------- */

export function farmlandTexture({ size = 2048, world = 440, center = null, seed = 3 } = {}) {
  let s = seed;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#56733f';
  ctx.fillRect(0, 0, size, size);
  const px = size / world;
  const palette = ['#6c8a45', '#7d9a4b', '#4f6d37', '#a39a56', '#8e8a4a', '#5e7d41', '#b3a868', '#7a6a47', '#667f3c'];
  // field patchwork in rotated blocks
  for (let b = 0; b < 26; b++) {
    const bx = r() * size, by = r() * size, ang = (r() - 0.5) * 0.6;
    const cols = 3 + Math.floor(r() * 4), rows = 3 + Math.floor(r() * 4);
    const fw = (8 + r() * 10) * px, fh = (8 + r() * 10) * px;
    ctx.save();
    ctx.translate(bx, by); ctx.rotate(ang);
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        ctx.fillStyle = palette[Math.floor(r() * palette.length)];
        ctx.fillRect(i * fw, j * fh, fw - px * 0.5, fh - px * 0.5);
        // crop rows
        ctx.strokeStyle = 'rgba(0,0,0,0.06)';
        ctx.lineWidth = 1;
        for (let k = 1; k < 6; k++) {
          ctx.beginPath(); ctx.moveTo(i * fw, j * fh + (k * fh) / 6); ctx.lineTo(i * fw + fw - px, j * fh + (k * fh) / 6); ctx.stroke();
        }
      }
    }
    ctx.restore();
  }
  // tree hedges / forest patches
  for (let i = 0; i < 1600; i++) {
    const x = r() * size, y = r() * size;
    ctx.fillStyle = `rgba(${30 + r() * 20},${55 + r() * 25},${25 + r() * 10},0.55)`;
    ctx.beginPath(); ctx.arc(x, y, (0.6 + r() * 1.4) * px, 0, 7); ctx.fill();
  }
  // river
  ctx.strokeStyle = '#3d6a86';
  ctx.lineWidth = 3.2 * px;
  ctx.lineCap = 'round';
  ctx.beginPath();
  let ry = size * 0.82;
  ctx.moveTo(0, ry);
  for (let x = 0; x <= size; x += size / 40) {
    ry += (r() - 0.5) * size * 0.03;
    ctx.lineTo(x, ry + Math.sin(x / size * 9) * size * 0.02);
  }
  ctx.stroke();
  // roads
  ctx.strokeStyle = 'rgba(200,190,160,0.55)';
  ctx.lineWidth = 0.9 * px;
  for (let i = 0; i < 7; i++) {
    ctx.beginPath();
    const vert = i % 2;
    let a = r() * size;
    ctx.moveTo(vert ? a : 0, vert ? 0 : a);
    for (let k = 1; k <= 12; k++) {
      a += (r() - 0.5) * size * 0.04;
      const b = (k / 12) * size;
      ctx.lineTo(vert ? a : b, vert ? b : a);
    }
    ctx.stroke();
  }
  // heated patch: 城镇 / 裸露地面 (比热容小、升温快)
  if (center) {
    const cx = size / 2 + center.x * px, cy = size / 2 + center.z * px, R = center.r * px;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, R);
    g.addColorStop(0, '#b8a27a'); g.addColorStop(0.75, '#a48f6a'); g.addColorStop(1, 'rgba(150,130,95,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fill();
    for (let i = 0; i < 260; i++) {
      const a = r() * Math.PI * 2, d = Math.sqrt(r()) * R * 0.8;
      const w = (0.5 + r() * 1.2) * px, h = (0.5 + r() * 1.2) * px;
      ctx.fillStyle = r() < 0.5 ? '#c9b89a' : (r() < 0.5 ? '#9a6f58' : '#d7d0c2');
      ctx.fillRect(cx + Math.cos(a) * d, cy + Math.sin(a) * d, w, h);
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** 远处带起伏丘陵的地面 */
export function makeGround({ radius = 220, flat = 90, hill = 14, texture, color = 0xffffff, seg = 160 } = {}) {
  const geo = new THREE.PlaneGeometry(radius * 2, radius * 2, seg, seg);
  geo.rotateX(-Math.PI / 2);
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), z = pos.getZ(i);
    const d = Math.hypot(x, z);
    const k = clamp01((d - flat) / (radius - flat));
    const n = Math.sin(x * 0.045) * Math.cos(z * 0.05) + 0.5 * Math.sin(x * 0.11 + z * 0.07) + 0.3 * Math.sin(z * 0.19 - x * 0.05);
    pos.setY(i, k * k * hill * (1.2 + n));
  }
  geo.computeVertexNormals();
  const mat = new THREE.MeshStandardMaterial({ map: texture || null, color, roughness: 0.95 });
  return new THREE.Mesh(geo, mat);
}

/** 简易树林 (InstancedMesh) */
export function makeTrees(n, { radius = 180, avoid = 20, color = 0x2f4a26, seed = 11 } = {}) {
  let s = seed;
  const r = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const geo = new THREE.ConeGeometry(0.28, 0.9, 6);
  geo.translate(0, 0.45, 0);
  const mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color, roughness: 1, flatShading: true }), n);
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), p = new THREE.Vector3(), sc = new THREE.Vector3();
  const c = new THREE.Color();
  for (let i = 0; i < n; i++) {
    let x, z;
    do { x = (r() * 2 - 1) * radius; z = (r() * 2 - 1) * radius; } while (Math.hypot(x, z) < avoid || Math.hypot(x, z) > radius);
    // clump
    p.set(x, 0, z);
    const k = 0.6 + r() * 0.9;
    sc.set(k, k * (0.8 + r() * 0.6), k);
    m.compose(p, q, sc);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, c.setHSL(0.26 + r() * 0.06, 0.35, 0.16 + r() * 0.1));
  }
  return mesh;
}

/** 六角雪花贴图 */
export function flakeTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  ctx.translate(size / 2, size / 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.95)';
  ctx.lineCap = 'round';
  const R = size * 0.44;
  for (let k = 0; k < 6; k++) {
    ctx.save();
    ctx.rotate((k * Math.PI) / 3);
    ctx.lineWidth = size * 0.06;
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(0, -R); ctx.stroke();
    ctx.lineWidth = size * 0.04;
    for (const f of [0.45, 0.7]) {
      ctx.beginPath();
      ctx.moveTo(0, -R * f); ctx.lineTo(R * 0.2, -R * (f + 0.15));
      ctx.moveTo(0, -R * f); ctx.lineTo(-R * 0.2, -R * (f + 0.15));
      ctx.stroke();
    }
    ctx.restore();
  }
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, R * 0.3);
  g.addColorStop(0, 'rgba(255,255,255,0.9)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g; ctx.fillRect(-R, -R, R * 2, R * 2);
  return new THREE.CanvasTexture(c);
}

/** 水滴贴图(上尖下圆) */
export function dropTexture(size = 64) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(size / 2, size * 0.62, 0, size / 2, size * 0.62, size * 0.3);
  g.addColorStop(0, 'rgba(255,255,255,1)'); g.addColorStop(0.7, 'rgba(255,255,255,0.75)'); g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(size / 2, size * 0.12);
  ctx.quadraticCurveTo(size * 0.78, size * 0.55, size / 2, size * 0.9);
  ctx.quadraticCurveTo(size * 0.22, size * 0.55, size / 2, size * 0.12);
  ctx.fill();
  return new THREE.CanvasTexture(c);
}
