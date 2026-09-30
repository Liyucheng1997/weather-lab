import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import {
  makeSky, softTexture, makeArrow, rand, clamp01, flakeTexture, dropTexture, makeDynLabel,
} from '../utils.js';
import { VolumeCloud } from '../lib/volume.js';
import { frame, polyline, fillPoly, label, C } from '../lib/chart.js';

/* 1 单位 ≈ 100 m；四个气柱只有"温度廓线"不同 */
const TOP = 30;
const COL_W = 8;          // 气柱半宽
const PER = 230;          // 每柱粒子数
const COLS = [
  { key: 'snow', name: '雪', x: -36, prof: [[0, -3], [10, -5], [20, -7], [30, -10]] },
  { key: 'pellet', name: '冰粒', x: -12, prof: [[0, -7], [9, -3], [13, 0], [16, 1.8], [19, 0], [30, -8]] },
  { key: 'frz', name: '冻雨', x: 12, prof: [[0, -3], [3, 0], [8, 4], [18, 4], [22, 0], [30, -6]] },
  { key: 'rain', name: '雨', x: 36, prof: [[0, 7], [10, 4], [20, 0], [30, -4]] },
];
const HAIL_X = 78;
const tempAt = (prof, y) => {
  if (y <= prof[0][0]) return prof[0][1];
  for (let i = 1; i < prof.length; i++) {
    if (y <= prof[i][0]) {
      const [y0, t0] = prof[i - 1], [y1, t1] = prof[i];
      return t0 + ((y - y0) / (y1 - y0)) * (t1 - t0);
    }
  }
  return prof[prof.length - 1][1];
};

const DECK_GLSL = /* glsl */ `
  float density(vec3 p) {
    float base = 30.5, top = 40.0;
    float h = smoothstep(base, base + 1.5, p.y) * (1.0 - smoothstep(top - 3.0, top, p.y));
    h *= smoothstep(52.0, 44.0, abs(p.x)) * smoothstep(13.0, 9.0, abs(p.z));
    if (h < 0.01) return 0.0;
    float n = shapeNoise(p * 0.06 + vec3(uTime * 0.01, 0.0, 0.0));
    float dn = detailNoise(p * 0.18 + vec3(uTime * 0.02, 0.0, 0.0));
    return clamp(h * saturate(remap(n, 0.2, 0.75, 0.2, 1.4)) * 1.6 - dn * 0.3, 0.0, 3.0);
  }
`;
const CB_CLIP = /* glsl */ `
  uniform float uCut;
  vec2 clipRay(vec3 ro, vec3 rd, vec2 t) {
    if (uCut > 0.5) {
      if (abs(rd.z) < 1e-5) return ro.z > 0.0 ? vec2(1.0, 0.0) : t;
      float tp = -ro.z / rd.z;
      if (rd.z < 0.0) t.x = max(t.x, tp); else t.y = min(t.y, tp);
    }
    return t;
  }
`;
const CB_GLSL = /* glsl */ `
  float density(vec3 p) {
    vec3 q = p - vec3(${HAIL_X.toFixed(1)}, 0.0, 0.0);
    float y = q.y;
    float r = length(q.xz * vec2(1.0, 1.3));
    float R = 9.0 + 2.0 * sin(y * 0.2);
    float tower = smoothstep(R, R - 3.0, r) * smoothstep(7.5, 9.0, y) * (1.0 - smoothstep(38.0, 42.0, y));
    float anvil = smoothstep(36.0, 38.5, y) * (1.0 - smoothstep(41.0, 44.0, y)) * smoothstep(20.0, 12.0, length((q.xz - vec2(4.0, 0.0)) * vec2(0.8, 1.2)));
    float d = max(tower, anvil);
    if (d < 0.01) return 0.0;
    float n = shapeNoise(p * 0.07 + vec3(0.0, -uTime * 0.03, 0.0));
    float dn = detailNoise(p * 0.2 + vec3(0.0, -uTime * 0.08, 0.0));
    float c = saturate(remap(n, 1.0 - d * 0.85, 1.0, 0.0, 1.0));
    return clamp((c - dn * 0.3 * (1.0 - c)) * 2.6, 0.0, 3.0);
  }
`;

function profileTexture(col) {
  const w = 256, h = 480;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(10,16,30,0.72)';
  ctx.beginPath(); ctx.roundRect(0, 0, w, h, 16); ctx.fill();
  const X = (T) => 30 + ((T + 12) / 22) * (w - 50);
  const Y = (y) => h - 30 - (y / TOP) * (h - 90);
  // warm shading
  ctx.fillStyle = 'rgba(255,110,80,0.28)';
  ctx.beginPath();
  ctx.moveTo(X(0), Y(0));
  for (let y = 0; y <= TOP; y += 0.25) ctx.lineTo(X(Math.max(0, tempAt(col.prof, y))), Y(y));
  ctx.lineTo(X(0), Y(TOP));
  ctx.fill();
  ctx.strokeStyle = 'rgba(180,210,255,0.6)';
  ctx.setLineDash([6, 5]); ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(X(0), Y(0)); ctx.lineTo(X(0), Y(TOP)); ctx.stroke();
  ctx.setLineDash([]);
  ctx.strokeStyle = '#ffb45c'; ctx.lineWidth = 5;
  ctx.beginPath();
  for (let y = 0; y <= TOP; y += 0.25) {
    const px = X(tempAt(col.prof, y)), py = Y(y);
    if (y === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.stroke();
  ctx.fillStyle = '#eaf2ff';
  ctx.font = '600 40px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(col.name, w / 2, 48);
  ctx.font = '22px "PingFang SC","Microsoft YaHei",sans-serif';
  ctx.fillStyle = '#9fc4ff';
  ctx.fillText('0℃', X(0), h - 6);
  ctx.fillStyle = '#b8c8dc';
  ctx.textAlign = 'left';
  ctx.fillText('-10', X(-10) - 14, h - 6);
  ctx.textAlign = 'right';
  ctx.fillText('+10℃', X(10) + 20, h - 6);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function hailInsetTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.userData.draw = (layers, grow) => {
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, 256, 256);
    ctx.fillStyle = 'rgba(10,16,30,0.78)';
    ctx.beginPath(); ctx.roundRect(0, 0, 256, 256, 18); ctx.fill();
    const R = 30 + layers * 16 + grow * 16;
    for (let k = layers; k >= 0; k--) {
      const r = k === layers ? R : 30 + k * 16;
      ctx.fillStyle = k % 2 ? 'rgba(235,245,255,0.95)' : 'rgba(170,205,235,0.75)';
      ctx.beginPath(); ctx.arc(128, 138, Math.min(r, 110), 0, Math.PI * 2); ctx.fill();
    }
    ctx.fillStyle = '#eaf2ff';
    ctx.font = '600 26px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`冰雹剖面 · ${layers + 1} 层`, 128, 30);
    tex.needsUpdate = true;
  };
  return tex;
}

export default class PrecipScene extends SceneBase {
  static bloom = { strength: 0.35, radius: 0.5, threshold: 0.82 };
  static info = {
    title: '雪 · 冰粒 · 冻雨 · 雨 · 冰雹',
    subtitle: '同样从云里落下，为什么到地面变成不同的样子？',
    note: '四个气柱里，云中落下的都是雪花；只是它们一路穿过的"温度层"不同。2008 年初我国南方的大范围冰灾，就是暖湿气流在上、冷空气在下形成"逆温层"导致的持续冻雨。',
  };
  static chart = { title: '当前气柱的温度廓线', h: 160 };
  static stages = [
    {
      title: '降水多从冰晶开始',
      text: '中纬度的云，中上部往往低于 0 ℃，冰晶与过冷水滴共存。冰面饱和水汽压比水面低，水汽不断从过冷水滴"搬"到冰晶上——冰晶迅速长大成雪花落下(贝吉隆过程)。落到地面是什么，取决于它一路经过的温度层。',
      cam: [0, 22, 96], target: [0, 16, 0], dur: 12,
    },
    {
      title: '雪：全程低于 0 ℃',
      text: '从云底到地面，整层气温都在 0 ℃ 以下，雪花一路不融化，保持六角形的冰晶结构落到地面，积累成雪。雪花的形状(星状、片状、柱状)取决于生长时的温度和湿度。',
      cam: [-24, 14, 42], target: [-36, 14, 0], dur: 12,
    },
    {
      title: '冰粒：薄暖层 + 厚冷层',
      text: '空中有一层略高于 0 ℃ 的"暖层"，雪花部分或全部融化；下方又有较厚的冷空气层，融化的水滴在落地前重新冻结，成为透明的小冰粒，落地会弹跳，打在伞上沙沙作响。',
      cam: [0, 14, 42], target: [-12, 14, 0], dur: 12,
    },
    {
      title: '冻雨：厚暖层 + 薄冷层',
      text: '暖层很厚，雪花完全化成雨滴；贴地冷层很薄，雨滴来不及冻结，成为低于 0 ℃ 仍保持液态的"过冷水滴"。它们一碰到电线、树枝、路面就立即冻结，裹上一层透明冰壳(雨凇)，压断电线、树木，道路如同溜冰场。',
      cam: [24, 12, 40], target: [12, 12, 0], dur: 14,
    },
    {
      title: '雨：暖层一直延伸到地面',
      text: '0 ℃ 层(融化层)以下温度都高于 0 ℃，雪花在下落途中全部融化，落地成雨。夏季我们见到的雨，大多也是这样"由雪化来"的；只有热带的暖云才能不经冰相、直接靠碰并形成雨。',
      cam: [48, 12, 42], target: [36, 12, 0], dur: 12,
    },
    {
      title: '冰雹：强对流中反复升降',
      text: '冰雹只来自强盛的积雨云。上升气流可超过 20 m/s，把冰粒一次次托到 0 ℃ 层以上：在过冷水多的区域，冰粒外面冻上一层透明冰；在水少的区域结一层不透明的白冰。如此反复，冰雹像洋葱一样一层层长大，直到上升气流再也托不住，砸向地面。',
      cam: [HAIL_X + 6, 22, 66], target: [HAIL_X - 4, 21, 0], dur: 16,
    },
  ];

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 48;
    this.camera.position.set(0, 22, 96);
    this.targetPos.set(0, 16, 0);
    this.controlCfg = { minDistance: 12, maxDistance: 220, maxPolarAngle: Math.PI * 0.52 };

    s.add(makeSky(0x6f7f94, 0xc7cfd8, { exponent: 0.8 }));
    s.fog = new THREE.Fog(0xb4bec9, 160, 420);
    s.add(new THREE.HemisphereLight(0xdfe7f2, 0x505a60, 1.3));
    const sunPos = new THREE.Vector3(-30, 80, 40);
    const sun = new THREE.DirectionalLight(0xffffff, 1.1);
    sun.position.copy(sunPos);
    s.add(sun);

    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(500, 300),
      new THREE.MeshStandardMaterial({ color: 0x59654f, roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    s.add(ground);

    // cloud deck + Cb for hail
    this.deck = new VolumeCloud({
      min: [-54, 30, -14], max: [54, 41, 14], density: DECK_GLSL,
      sunDir: sunPos.toArray(), sunIntensity: 1.2, ambTop: 0xc3cedb, ambBottom: 0x5a6470,
      sigma: 0.8, lightStep: 0.7, steps: 48, lightSteps: 4, minStep: 0.3,
    });
    s.add(this.deck.mesh);
    this.cb = new VolumeCloud({
      min: [HAIL_X - 22, 7, -16], max: [HAIL_X + 26, 45, 16], density: CB_GLSL, clip: CB_CLIP,
      uniforms: { uCut: { value: 0 } },
      sunDir: sunPos.toArray(), sunIntensity: 1.3, ambTop: 0xb4c2d4, ambBottom: 0x3a4452,
      sigma: 0.9, lightStep: 0.8, steps: 64, lightSteps: 5, minStep: 0.35,
    });
    s.add(this.cb.mesh);

    // ---- columns ----
    this.cols = COLS.map((c) => ({ ...c }));
    const edgeMat = new THREE.LineBasicMaterial({ color: 0xcfe0ff, transparent: true, opacity: 0.25 });
    for (const col of this.cols) {
      const box = new THREE.BoxGeometry(COL_W * 2, TOP, COL_W * 2);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(box), edgeMat);
      edges.position.set(col.x, TOP / 2, 0);
      s.add(edges);
      // warm/cold layer slabs
      let y0 = 0, warm = tempAt(col.prof, 0.01) > 0;
      const slabs = [];
      for (let y = 0.25; y <= TOP + 0.01; y += 0.25) {
        const w = tempAt(col.prof, y) > 0;
        if (w !== warm || y >= TOP) { slabs.push([y0, y, warm]); y0 = y; warm = w; }
      }
      for (const [a, b, w] of slabs) {
        const m = new THREE.Mesh(
          new THREE.BoxGeometry(COL_W * 2 - 0.2, b - a, COL_W * 2 - 0.2),
          new THREE.MeshBasicMaterial({ color: w ? 0xff6a4a : 0x4a8cff, transparent: true, opacity: w ? 0.13 : 0.07, depthWrite: false }),
        );
        m.position.set(col.x, (a + b) / 2, 0);
        m.renderOrder = 1;
        s.add(m);
      }
      // profile panel
      const panel = new THREE.Mesh(
        new THREE.PlaneGeometry(9, 17),
        new THREE.MeshBasicMaterial({ map: profileTexture(col), transparent: true, depthWrite: false }),
      );
      panel.position.set(col.x, 15, -COL_W - 0.5);
      s.add(panel);
      // ground patch per column
      const gmat = new THREE.MeshStandardMaterial({ color: 0x59654f, roughness: 1, transparent: true });
      const g = new THREE.Mesh(new THREE.CircleGeometry(COL_W * 0.95, 40), gmat);
      g.rotation.x = -Math.PI / 2;
      g.position.set(col.x, 0.03, 0);
      s.add(g);
      col.groundMat = gmat;
      col.acc = 0;
    }
    // freezing-rain props: 电线杆 + 电线 + 冰柱
    const frz = this.cols[2];
    const poleMat = new THREE.MeshStandardMaterial({ color: 0x6a5a48 });
    for (const dx of [-6, 6]) {
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.25, 7), poleMat);
      pole.position.set(frz.x + dx, 3.5, 2);
      s.add(pole);
    }
    const wireCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(frz.x - 6, 6.6, 2), new THREE.Vector3(frz.x, 5.8, 2), new THREE.Vector3(frz.x + 6, 6.6, 2),
    ]);
    s.add(new THREE.Mesh(new THREE.TubeGeometry(wireCurve, 30, 0.06, 6), new THREE.MeshStandardMaterial({ color: 0x222222 })));
    this.iceMat = new THREE.MeshPhysicalMaterial({
      color: 0xdff2ff, roughness: 0.05, metalness: 0, transparent: true, opacity: 0, clearcoat: 1,
    });
    this.iceWire = new THREE.Mesh(new THREE.TubeGeometry(wireCurve, 30, 0.22, 8), this.iceMat);
    s.add(this.iceWire);
    this.icicles = [];
    for (let i = 0; i < 16; i++) {
      const u = 0.08 + (i / 15) * 0.84;
      const p = wireCurve.getPoint(u);
      const ic = new THREE.Mesh(new THREE.ConeGeometry(0.1, 1, 6), this.iceMat);
      ic.rotation.x = Math.PI;
      ic.position.copy(p);
      ic.userData.len = rand(0.5, 1.3);
      ic.userData.baseY = p.y - 0.1;
      ic.scale.set(1, 0.01, 1);
      s.add(ic);
      this.icicles.push(ic);
    }
    // 冻雨下的小树
    const tree = new THREE.Group();
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.22, 3), poleMat);
    trunk.position.y = 1.5;
    tree.add(trunk);
    for (let k = 0; k < 5; k++) {
      const br = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.09, 2.2), poleMat);
      br.position.set(Math.cos(k * 1.3) * 0.6, 2.4 + k * 0.2, Math.sin(k * 1.3) * 0.6);
      br.rotation.set(Math.sin(k * 1.3) * 0.8, 0, -Math.cos(k * 1.3) * 0.8);
      tree.add(br);
      const iceBr = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 2.3), this.iceMat);
      iceBr.position.copy(br.position); iceBr.rotation.copy(br.rotation);
      tree.add(iceBr);
    }
    tree.position.set(frz.x - 3, 0, -3);
    s.add(tree);

    // ---- particles ----
    this.flakes = this.addPoints(PER * 4, flakeTexture());
    this.drops = this.addPoints(PER * 4, dropTexture(), { blending: THREE.AdditiveBlending });
    this.pd = [];
    for (let c = 0; c < 4; c++) for (let i = 0; i < PER; i++) this.pd.push(this._newP(c, true));
    // splash / bounce
    this.fx = this.addPoints(160, softTexture(), { blending: THREE.AdditiveBlending });
    this.fxd = Array.from({ length: 160 }, () => ({ life: 0 }));

    // ---- hail ----
    this.hailArrows = [];
    for (let i = 0; i < 6; i++) {
      const a = makeArrow(0xffe0a0, 4);
      a.userData.phase = i / 6;
      a.userData.dx = rand(-2.5, 2.5);
      a.userData.mat.depthTest = false;
      a.traverse((o) => { o.renderOrder = 55; });
      s.add(a);
      this.hailArrows.push(a);
    }
    this.hail = this.addPoints(1, softTexture(), { depthTest: false });
    this.hail.points.renderOrder = 60;
    this.hailSmall = this.addPoints(40, softTexture(), { depthTest: false });
    this.hailSmall.points.renderOrder = 59;
    this.hs = Array.from({ length: 40 }, () => ({ y: -10 }));
    this.hailTrail = [];
    this.trailGeo = new THREE.BufferGeometry();
    this.trailPos = new Float32Array(400 * 3);
    this.trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    const trail = new THREE.Line(this.trailGeo, new THREE.LineBasicMaterial({ color: 0xbfe4ff, transparent: true, opacity: 0.7, depthTest: false }));
    trail.frustumCulled = false;
    trail.renderOrder = 58;
    s.add(trail);
    this.insetTex = hailInsetTexture();
    this.inset = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.insetTex, depthTest: false, transparent: true }));
    this.inset.scale.set(9, 9, 1);
    this.inset.position.set(HAIL_X - 21, 33, 4);
    this.inset.renderOrder = 70;
    s.add(this.inset);
    this._resetHail();
    // 0 ℃ 层标记
    const fl = new THREE.Mesh(
      new THREE.PlaneGeometry(30, 22),
      new THREE.MeshBasicMaterial({ color: 0x8fc0ff, transparent: true, opacity: 0.12, side: THREE.DoubleSide, depthWrite: false }),
    );
    fl.rotation.x = -Math.PI / 2;
    fl.position.set(HAIL_X, 16, 0);
    s.add(fl);

    this.curCol = 0;
    this.labelStat = makeDynLabel({ worldH: 2.2, width: 360, fontSize: 24 });
    this.labelStat.position.set(HAIL_X - 16, 6, 8);
    s.add(this.labelStat);

    this.addLabel('云中：冰晶 + 过冷水滴 → 雪花', 0, 44, 0, { worldH: 3, stages: [0] });
    this.addLabel('红 = 高于 0 ℃ 的暖层 · 蓝 = 冷层', 0, -2.5, 12, { worldH: 2.6, stages: [0] });
    this.addLabel('积雪', -36, 1.5, 9, { worldH: 2, stages: [1] });
    this.addLabel('融化 → 再冻结', -21, 14, 8, { worldH: 2, stages: [2] });
    this.addLabel('冰粒弹跳', -12, 2, 9, { worldH: 2, stages: [2] });
    this.addLabel('过冷水滴', 22, 3, 8, { worldH: 2, stages: [3] });
    this.addLabel('触物即冻 · 雨凇', 12, 9, 6, { worldH: 2.2, stages: [3] });
    this.addLabel('0 ℃ 层 · 融化', 47, 20, 8, { worldH: 2, stages: [4] });
    this.addLabel('强上升气流 > 20 m/s', HAIL_X - 14, 30, 6, { worldH: 2.4, stages: [5] });
    this.addLabel('0 ℃ 层', HAIL_X - 17, 16, 6, { worldH: 2, stages: [5] });
  }

  _newP(c, scatter) {
    const col = COLS[c];
    return {
      c,
      x: col.x + rand(-COL_W + 0.5, COL_W - 0.5),
      z: rand(-COL_W + 0.5, COL_W - 0.5),
      y: scatter ? rand(0, TOP) : TOP + rand(0, 1),
      melt: 0, frz: 0, state: 'snow', seed: rand(0, 9), rot: rand(0, 6), land: 0,
    };
  }

  _resetHail() {
    this.h = { x: HAIL_X - 3, y: 12, z: -0.6, vy: 0, layers: 0, grow: 0, phase: 'up', inCore: true, landed: 0 };
    this.hailTrail.length = 0;
  }

  onStage(i) {
    if (i === 5) this._resetHail();
    this.curCol = i >= 1 && i <= 4 ? i - 1 : this.curCol;
  }

  update(dt) {
    super.update(dt);
    const t = this.t;
    this.deck.uniforms.uTime.value = t;
    this.cb.uniforms.uTime.value = t;
    this.cb.uniforms.uCut.value = this.stage === 5 ? 1 : 0;

    // ---- precipitation microphysics (per column) ----
    for (let i = 0; i < this.pd.length; i++) {
      const p = this.pd[i];
      const col = this.cols[p.c];
      if (p.land > 0) {
        p.land -= dt;
        if (p.land <= 0) this.pd[i] = this._newP(p.c, false);
      } else {
        const T = tempAt(col.prof, p.y);
        if (p.state === 'snow' || p.state === 'melting') {
          if (T > 0) { p.melt += dt * T * 0.4; p.state = 'melting'; }
          if (p.melt >= 1) { p.state = 'drop'; p.melt = 1; }
          if (T < -0.5 && p.state === 'melting') { p.frz += dt * -T * 0.4; if (p.frz > 0.6) p.state = 'pellet'; }
        } else if (p.state === 'drop' || p.state === 'super') {
          if (T < 0) {
            p.state = 'super';
            p.frz += dt * -T * 0.28;
            if (p.frz >= 1) p.state = 'pellet';
          }
        }
        const v = p.state === 'snow' ? 2.2 : p.state === 'melting' ? 2.2 + p.melt * 3 : p.state === 'pellet' ? 6.5 : 6;
        p.y -= v * dt;
        if (p.state === 'snow' || p.state === 'melting') {
          p.x += Math.sin(t * 1.3 + p.seed) * dt * 0.8 * (1 - p.melt);
          p.rot += dt * 0.8;
        }
        if (p.y <= 0.15) {
          p.y = 0.15;
          if (p.state === 'snow') { p.land = 3; col.acc = Math.min(1, col.acc + 0.0015); }
          else if (p.state === 'pellet') { p.land = 0.01; this._fx(p.x, p.z, 'bounce'); col.acc = Math.min(1, col.acc + 0.001); }
          else if (p.state === 'super') { p.land = 0.01; this._fx(p.x, p.z, 'glaze'); col.acc = Math.min(1, col.acc + 0.0012); }
          else { p.land = 0.01; this._fx(p.x, p.z, 'splash'); col.acc = Math.min(1, col.acc + 0.001); }
        }
      }
      // render
      const landed = p.land > 0 && p.state === 'snow';
      const fa = p.state === 'snow' ? 1 : p.state === 'melting' ? 1 - p.melt : 0;
      const fade = landed ? p.land / 3 : 1;
      this.flakes.set(i, p.x, p.y, p.z, 0.75 * (1 - p.melt * 0.5), 1, 1, 1, fa * 0.9 * fade, p.rot);
      let da = 0, r = 0.6, g = 0.8, b = 1, sz = 0.35;
      if (p.state === 'melting') { da = p.melt * 0.8; }
      else if (p.state === 'drop') { da = 0.75; }
      else if (p.state === 'super') { da = 0.95; r = 0.55; g = 1; b = 0.95; sz = 0.4; }
      else if (p.state === 'pellet') { da = 0.95; r = 0.95; g = 0.97; b = 1; sz = 0.3; }
      if (p.land > 0 && p.state !== 'snow') da = 0;
      this.drops.set(i, p.x, p.y, p.z, sz, r, g, b, da);
    }
    this.flakes.commit();
    this.drops.commit();

    // ground response
    const [snow, pel, frz, rain] = this.cols;
    snow.groundMat.color.setRGB(0.35 + 0.6 * snow.acc, 0.4 + 0.56 * snow.acc, 0.31 + 0.66 * snow.acc);
    pel.groundMat.color.setRGB(0.35 + 0.35 * pel.acc, 0.4 + 0.33 * pel.acc, 0.31 + 0.45 * pel.acc);
    frz.groundMat.color.setRGB(0.3 + 0.25 * frz.acc, 0.36 + 0.3 * frz.acc, 0.33 + 0.45 * frz.acc);
    frz.groundMat.roughness = 1 - 0.9 * frz.acc;
    frz.groundMat.metalness = 0.3 * frz.acc;
    rain.groundMat.color.setRGB(0.35 - 0.12 * rain.acc, 0.4 - 0.12 * rain.acc, 0.31 - 0.04 * rain.acc);
    rain.groundMat.roughness = 1 - 0.8 * rain.acc;
    this.iceMat.opacity = 0.2 + 0.65 * frz.acc;
    for (const ic of this.icicles) ic.scale.set(1, 0.01 + ic.userData.len * frz.acc * 1.4, 1);
    for (const ic of this.icicles) ic.position.y = ic.userData.baseY - ic.scale.y * 0.5;

    // fx
    for (let i = 0; i < this.fxd.length; i++) {
      const f = this.fxd[i];
      if (f.life > 0) {
        f.life -= dt;
        if (f.kind === 'bounce') { f.vy -= 30 * dt; f.y = Math.max(0.1, f.y + f.vy * dt); }
      }
      const k = Math.max(0, f.life / (f.max || 1));
      const col = f.kind === 'glaze' ? [0.7, 1, 1] : f.kind === 'bounce' ? [1, 1, 1] : [0.6, 0.8, 1];
      this.fx.set(i, f.x || 0, f.y ?? -5, f.z || 0, f.kind === 'splash' ? 0.8 * (1.5 - k) : 0.45, col[0], col[1], col[2], k * 0.8);
    }
    this.fx.commit();

    this._updateHail(dt);
  }

  _fx(x, z, kind) {
    const f = this.fxd.find((q) => q.life <= 0);
    if (!f) return;
    f.x = x; f.z = z; f.y = 0.2; f.kind = kind;
    f.vy = kind === 'bounce' ? rand(4, 7) : 0;
    f.life = f.max = kind === 'bounce' ? 0.5 : 0.35;
  }

  _updateHail(dt) {
    const t = this.t;
    const h = this.h;
    const core = HAIL_X - 1;
    // updraft arrows
    for (const a of this.hailArrows) {
      const cyc = (t * 0.35 + a.userData.phase) % 1;
      a.position.set(core + a.userData.dx, 8 + cyc * 26, -0.8);
      a.userData.mat.opacity = 0.55 * Math.sin(cyc * Math.PI);
    }
    if (h.landed > 0) {
      h.landed -= dt;
      if (h.landed <= 0) this._resetHail();
    } else {
      const size = 0.35 + h.layers * 0.14 + h.grow * 0.14;
      const updraft = 13;               // 演示单位
      const fall = 5 + size * 9;
      if (h.phase === 'up') {
        h.vy = updraft - fall * 0.4;
        h.x += (core - h.x) * dt * 2;
        if (h.y > 30 + Math.random() * 3) { h.phase = 'out'; }
      } else if (h.phase === 'out') {
        h.vy = -fall;
        h.x += dt * 5;
        if (h.y < 16) {
          if (h.layers < 4) { h.phase = 'up'; h.layers++; h.grow = 0; } else { h.phase = 'fall'; }
        }
      } else {
        h.vy = -fall * 1.3;
        h.x += dt * 2;
      }
      if (h.y > 16 && h.phase !== 'fall') h.grow = Math.min(1, h.grow + dt * 0.35);
      h.y += h.vy * dt;
      if (h.y <= 0.3) { h.y = 0.3; h.landed = 3; }
      this.hailTrail.push([h.x, h.y, h.z]);
      if (this.hailTrail.length > 400) this.hailTrail.shift();
    }
    const size = 0.35 + h.layers * 0.14 + h.grow * 0.14;
    this.hail.set(0, h.x, h.y, h.z, size * 2.2, 0.9, 0.97, 1, 1);
    this.hail.commit();
    this.trailPos.fill(0);
    this.hailTrail.forEach((p, i) => { this.trailPos[i * 3] = p[0]; this.trailPos[i * 3 + 1] = p[1]; this.trailPos[i * 3 + 2] = p[2]; });
    this.trailGeo.setDrawRange(0, this.hailTrail.length);
    this.trailGeo.attributes.position.needsUpdate = true;
    if ((this._insetTick = (this._insetTick || 0) + 1) % 6 === 0) this.insetTex.userData.draw(h.layers, h.grow);
    this.inset.visible = this.stage === 5 || this.stage === 0;
    const d = (1 + h.layers * 0.8 + h.grow * 0.8).toFixed(1);
    this.labelStat.visible = this.labelsOn && (this.stage === 5);
    this.labelStat.userData.set(h.landed > 0 ? `冰雹落地 · 直径约 ${d} cm` : `第 ${h.layers + 1} 次循环 · 直径约 ${d} cm`);

    // 小冰雹随机落下
    for (let i = 0; i < this.hs.length; i++) {
      const q = this.hs[i];
      if (q.y < 0.3) { if (Math.random() < dt * 0.4) { q.x = HAIL_X + rand(0, 8); q.z = rand(-6, 6); q.y = 9; q.v = rand(12, 18); } }
      else q.y -= q.v * dt;
      this.hailSmall.set(i, q.x || 0, q.y, q.z || 0, 0.5, 0.9, 0.95, 1, q.y > 0.3 ? 0.9 : 0);
    }
    this.hailSmall.commit();
  }

  drawChart(ctx, w, h) {
    const col = COLS[this.curCol];
    const f = frame(ctx, w, h, {
      x: [-12, 10], y: [0, 3], xTicks: [-10, -5, 0, 5, 10], yTicks: [0, 1, 2, 3],
      xFmt: (v) => `${v}℃`, yFmt: (v) => `${v}km`, pad: { l: 34, b: 18 },
    });
    const { X, Y } = f;
    const warm = [[X(0), Y(0)]];
    const line = [];
    for (let y = 0; y <= TOP; y += 0.25) {
      const T = tempAt(col.prof, y);
      line.push([X(T), Y(y / 10)]);
      warm.push([X(Math.max(0, T)), Y(y / 10)]);
    }
    warm.push([X(0), Y(3)]);
    fillPoly(ctx, warm, 'rgba(255,110,80,0.25)');
    polyline(ctx, [[X(0), f.y0], [X(0), f.y1]], 'rgba(180,210,255,0.6)', 1, [4, 3]);
    polyline(ctx, line, C.orange, 2.2);
    label(ctx, `「${col.name}」的温度廓线`, f.x1 - 4, f.y1 + 6, C.white, 'right');
    label(ctx, '暖层 > 0℃', f.x1 - 4, f.y1 + 20, '#ff9a80', 'right');
    label(ctx, '点击步骤 2–5 切换气柱', f.x1 - 4, f.y0 - 8, C.dim, 'right');
  }

  getStatus() {
    const c = this.cols;
    return {
      label: '地面累积',
      progress: Math.max(...c.map((q) => q.acc)),
      text: `积雪 ${Math.round(c[0].acc * 100)}% · 冰粒 ${Math.round(c[1].acc * 100)}% · 雨凇 ${Math.round(c[2].acc * 100)}%`,
    };
  }
}
