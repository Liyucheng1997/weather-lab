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
    fg = '#eaf2ff', bg = 'rgba(10,16,30,0.68)', stroke = 'rgba(150,190,255,0.4)',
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
  const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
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
