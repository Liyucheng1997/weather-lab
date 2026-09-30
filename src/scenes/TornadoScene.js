import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import {
  makeSky, softTexture, puffTexture, rand, clamp01, farmlandTexture, makeGround, makeTrees, makeArrow,
} from '../utils.js';
import { VolumeCloud } from '../lib/volume.js';
import { frame, polyline, label, C } from '../lib/chart.js';

/* 超级单体：1 单位 ≈ 200 m，龙卷漏斗宽度夸大 */
const BASE = 12;           // 云底
const TUBE_N = 520;
const MESO_N = 360;
const DEBRIS_N = 320;

const SUPERCELL_GLSL = /* glsl */ `
  uniform float uMeso, uWall, uFunnel, uRot;
  float density(vec3 p) {
    float y = p.y;
    float d = 0.0;
    // ---- 超级单体主塔 (上升气流区) + 过冲云顶 ----
    vec3 q = p - vec3(4.0, 0.0, -6.0);
    float rq = length(q.xz);
    float R = 15.0 + 3.0 * smoothstep(${BASE.toFixed(1)}, 30.0, y) - 5.0 * smoothstep(38.0, 48.0, y);
    float tower = smoothstep(R, R - 5.0, rq) * smoothstep(${BASE.toFixed(1)}, ${(BASE + 1).toFixed(1)}, y) * (1.0 - smoothstep(44.0, 49.0, y));
    float over = smoothstep(7.0, 3.0, length(q.xz - vec2(-1.0, 1.0))) * smoothstep(44.0, 46.0, y) * (1.0 - smoothstep(50.0, 53.0, y));
    // 砧状云，向下风向(+x)伸展
    float anv = smoothstep(42.0, 45.0, y) * (1.0 - smoothstep(47.5, 50.0, y)) * smoothstep(32.0, 22.0, length((p.xz - vec2(26.0, -6.0)) * vec2(0.6, 1.0)));
    d = max(max(tower, over), anv);
    // 前侧下沉区的降水云底略低
    d = max(d, smoothstep(12.0, 8.0, length((p.xz - vec2(22.0, -12.0)) * vec2(0.8, 1.0))) * smoothstep(9.5, 10.5, y) * step(y, ${(BASE + 1).toFixed(1)}));
    // ---- 墙云：中气旋下方下垂、旋转的云底 ----
    float rw = length(p.xz);
    float wallB = ${BASE.toFixed(1)} - 3.8 * uWall * (1.0 - pow(saturate(rw / 9.0), 2.0));
    d = max(d, smoothstep(9.5, 6.0, rw) * smoothstep(wallB - 0.4, wallB + 1.2, y) * step(y, ${(BASE + 1).toFixed(1)}) * uWall);
    // ---- 龙卷漏斗云 ----
    vec2 c = vec2(sin(y * 0.28 + uTime * 0.6) * 0.5 * (1.0 - y / ${BASE.toFixed(1)}), cos(y * 0.22 + uTime * 0.5) * 0.4 * (1.0 - y / ${BASE.toFixed(1)}));
    float rf = 0.9 + 3.6 * pow(saturate(y / ${BASE.toFixed(1)}), 1.8);
    float fb = ${BASE.toFixed(1)} * (1.0 - uFunnel);
    float rfun = length(p.xz - c);
    float fun = smoothstep(rf, rf * 0.45, rfun) * smoothstep(fb - 0.3, fb + 0.8, y) * step(y, ${(BASE + 1).toFixed(1)});
    // 贴地碎屑云
    float deb = uFunnel * smoothstep(0.9, 1.0, uFunnel) * smoothstep(4.5, 1.5, rw) * (1.0 - smoothstep(0.5, 3.5, y));
    if (d < 0.01 && fun < 0.01 && deb < 0.01) return 0.0;
    // 云体整体缓慢旋转(刚体)，漏斗单独快速旋转 —— 避免差速旋转把噪声拉成条纹
    float th = atan(p.z, p.x);
    float ths = th - uRot * 0.25;
    vec3 qr = vec3(rw * cos(ths), y, rw * sin(ths));
    float n = shapeNoise(qr * 0.06 + vec3(0.0, -uTime * 0.02, 0.0));
    float dn = detailNoise(qr * 0.18 + vec3(0.0, -uTime * 0.05, 0.0));
    float cc = saturate(remap(n, 1.0 - d * 0.85, 1.0, 0.0, 1.0));
    cc = cc - dn * 0.3 * (1.0 - cc);
    float ff = 0.0;
    if (fun > 0.01 || deb > 0.01) {
      float thf = atan(p.z - c.y, p.x - c.x) - uTime * 7.0;
      vec3 qf = vec3(cos(thf) * rfun * 3.0, y * 0.6 - uTime * 1.5, sin(thf) * rfun * 3.0);
      float fn = detailNoise(qf * 0.25);
      ff = fun * (0.6 + 0.8 * fn);
      deb *= 0.4 + fn;
    }
    return clamp(cc * 2.6 + ff * 3.2 + deb * 0.7, 0.0, 3.0);
  }
`;
const SC_ALBEDO = /* glsl */ `
  vec3 albedo(vec3 p, float d) {
    float r = length(p.xz);
    float deb = smoothstep(4.0, 2.0, r) * (1.0 - smoothstep(0.5, 3.5, p.y)) * uFunnel;
    return mix(vec3(1.0), vec3(0.45, 0.36, 0.28), deb);
  }
`;

export default class TornadoScene extends SceneBase {
  static bloom = { strength: 0.25, radius: 0.5, threshold: 0.9 };
  static info = {
    title: '龙卷风',
    subtitle: '风切变 · 涡管竖立 · 中气旋 · 漏斗云',
    note: '强龙卷大多出自"超级单体"雷暴。美国中部大平原春季，墨西哥湾暖湿气流在低层、干冷空气在高层，风切变又强，因此龙卷最多；我国龙卷多见于江苏、广东等地，常与飑线或台风外围雨带有关。',
  };
  static chart = { title: '风切变廓线 / 龙卷切向风 (兰金涡)', h: 160 };
  static stages = [
    {
      title: '风切变：低层空气开始"滚动"',
      text: '风速(和风向)随高度迅速增大叫风切变。靠近地面的风受摩擦减慢，上层的风更快——夹在中间的空气就像擀面杖下的面团一样被搓动，形成绕水平轴旋转的看不见的"水平涡管"。',
      cam: [34, 10, 44], target: [0, 5, -2], dur: 12,
    },
    {
      title: '上升气流把涡管竖起来',
      text: '强烈发展的雷暴有一股强大的上升气流。它把水平涡管的中段向上抬起，使涡管弯成拱形：一侧变成逆时针旋转的竖直涡旋，另一侧顺时针——水平旋转被"倾斜"成了竖直旋转。',
      cam: [30, 16, 50], target: [0, 9, -2], dur: 12,
    },
    {
      title: '中气旋 · 超级单体',
      text: '逆时针旋转的上升气流被雷暴吸入并持续加强，形成直径 3–10 km 的中尺度气旋(中气旋)，带有中气旋的长寿命雷暴叫超级单体。中气旋下方，云底局部下垂并缓慢旋转，形成"墙云"——龙卷的重要前兆。',
      cam: [48, 22, 74], target: [4, 16, -4], dur: 13,
    },
    {
      title: '拉伸加速 · 漏斗云触地',
      text: '后侧下沉气流(RFD)绕着中气旋卷下，与上升气流共同把旋转气柱拉长变细。就像花样滑冰运动员收拢手臂，旋转气柱越细转得越快(角动量守恒)。气压骤降使水汽凝结，漏斗云从墙云下伸，触地即成为龙卷风。',
      cam: [22, 6, 34], target: [0, 6, 0], dur: 14,
    },
    {
      title: '龙卷风的威力 · EF 等级',
      text: '龙卷直径通常几十到几百米，风速可超过 100 m/s，是地球上最强的地面风。按破坏程度分为 EF0–EF5 级。它移动路径狭窄但破坏惊人，中心气压比周围低数十百帕，建筑物、车辆会被卷起，碎屑形成地面的"碎屑云"。',
      cam: [16, 3, 24], target: [0, 5, 0], dur: 14,
    },
  ];

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 50;
    this.camera.position.set(34, 10, 44);
    this.targetPos.set(0, 5, -2);
    this.controlCfg = { minDistance: 8, maxDistance: 200, maxPolarAngle: Math.PI * 0.5 };

    this.sky = makeSky(0x3f4c5e, 0xa7ad9f, { exponent: 0.7 });
    s.add(this.sky);
    s.fog = new THREE.Fog(0x8f968c, 110, 360);
    s.add(new THREE.HemisphereLight(0xc9d2dc, 0x4a4a38, 1.1));
    const sunPos = new THREE.Vector3(-50, 40, 30);
    const sun = new THREE.DirectionalLight(0xffe8c8, 1.5);
    sun.position.copy(sunPos);
    s.add(sun);

    s.add(makeGround({ radius: 240, flat: 110, hill: 8, texture: farmlandTexture({ world: 480, seed: 21 }) }));
    s.add(makeTrees(500, { radius: 90, avoid: 6, seed: 7 }));

    this.cloud = new VolumeCloud({
      min: [-24, 0.05, -34], max: [62, 54, 20],
      density: SUPERCELL_GLSL, albedo: SC_ALBEDO,
      uniforms: { uMeso: { value: 0 }, uWall: { value: 0 }, uFunnel: { value: 0 }, uRot: { value: 0 } },
      sunDir: sunPos.toArray(), sunIntensity: 1.35, ambTop: 0x9ea9b6, ambBottom: 0x2f3438,
      sigma: 0.9, lightStep: 0.8, steps: 84, lightSteps: 5, minStep: 0.3,
    });
    s.add(this.cloud.mesh);

    // wind shear arrows (沿 +x 的风随高度增强)
    this.shear = new THREE.Group();
    for (const [h, len] of [[1, 2.5], [3.5, 5], [6.5, 8], [10, 11]]) {
      const a = makeArrow(0x9fe0ff, len);
      a.rotation.z = -Math.PI / 2;
      a.position.set(-22, h, 12);
      a.userData.mat.opacity = 0.8;
      a.userData.mat.depthTest = false;
      a.traverse((o) => { o.renderOrder = 40; });
      this.shear.add(a);
    }
    s.add(this.shear);

    // horizontal vortex tube tracers
    this.tube = this.addPoints(TUBE_N, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.tube.points.renderOrder = 45;
    this.td = Array.from({ length: TUBE_N }, () => ({ s: rand(-1, 1), ph: rand(0, Math.PI * 2), r: rand(1.2, 2.2) }));

    // mesocyclone tracers (spiral updraft)
    this.meso = this.addPoints(MESO_N, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.meso.points.renderOrder = 46;
    this.md = Array.from({ length: MESO_N }, () => ({ y: rand(0, BASE + 8), th: rand(0, Math.PI * 2), r: rand(2, 9) }));

    // RFD arrows
    this.rfd = new THREE.Group();
    const mkArc = (pts, color) => {
      const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p)));
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false });
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.3, 8, false), mat);
      const head = new THREE.Mesh(new THREE.ConeGeometry(0.8, 2, 10), mat);
      head.position.copy(curve.getPoint(1));
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), curve.getTangent(1));
      tube.renderOrder = head.renderOrder = 44;
      this.rfd.add(tube, head);
    };
    mkArc([[-12, 14, -6], [-10, 7, -2], [-7, 2, 3], [-1, 1.5, 6], [4, 1.5, 3]], 0x8fc6ff);        // 后侧下沉气流
    mkArc([[22, 14, -12], [20, 6, -10], [16, 1.5, -6], [9, 1.5, -3]], 0x6fa8e8);                  // 前侧下沉气流
    s.add(this.rfd);

    // debris
    this.debris = this.addPoints(DEBRIS_N, puffTexture());
    this.debris.points.renderOrder = 5;
    this.dd = Array.from({ length: DEBRIS_N }, () => this._newDebris(true));
    this.chips = this.addPoints(120, softTexture());
    this.cd = Array.from({ length: 120 }, () => ({ th: rand(0, 6.28), r: rand(0.5, 3), y: rand(0, 8), v: rand(1, 4) }));

    // rain curtain (forward flank)
    this.rainGeo = new THREE.BufferGeometry();
    this.rainPos = new Float32Array(500 * 6);
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    const rain = new THREE.LineSegments(this.rainGeo, new THREE.LineBasicMaterial({ color: 0xb8c4d2, transparent: true, opacity: 0.35, depthWrite: false }));
    rain.frustumCulled = false;
    s.add(rain);
    this.rd = Array.from({ length: 500 }, () => ({ x: rand(14, 32), z: rand(-22, -2), y: rand(0, 10), v: rand(18, 24) }));

    this.tilt = 0; this.mesoK = 0; this.wall = 0; this.funnel = 0; this.rot = 0;

    this.addLabel('风随高度增强 = 风切变', -22, 13, 12, { worldH: 2, stages: [0] });
    this.addLabel('水平涡管', 6, 3, 12, { worldH: 2, stages: [0] });
    this.addLabel('上升气流', 0, 14, 0, { worldH: 2, stages: [1] });
    this.addLabel('逆时针 ↺', 3, 5, 15, { worldH: 1.8, stages: [1] });
    this.addLabel('顺时针 ↻', 3, 5, -17, { worldH: 1.8, stages: [1] });
    this.addLabel('中气旋 (旋转上升气流)', -12, 22, 0, { worldH: 2.6, stages: [2] });
    this.addLabel('墙云', -9, 9, 4, { worldH: 2.2, stages: [2, 3] });
    this.addLabel('砧状云', 34, 50, -6, { worldH: 2.8, stages: [2] });
    this.addLabel('后侧下沉气流 RFD', -14, 5, 6, { worldH: 2, stages: [3] });
    this.addLabel('漏斗云', 3.5, 8, 2, { worldH: 1.8, stages: [3, 4] });
    this.addLabel('碎屑云', 4, 1.5, 3, { worldH: 1.6, stages: [4] });
  }

  _newDebris(scatter) {
    return { th: rand(0, Math.PI * 2), r: rand(0.8, 2.5), y: scatter ? rand(0, 4) : 0.1, life: rand(1.5, 3), max: 3 };
  }

  onStage(i) {
    if (i <= 2) this.funnel = 0;
  }

  update(dt) {
    super.update(dt);
    const t = this.t;
    const st = this.stage;
    const ap = (cur, target, rate) => cur + (target - cur) * Math.min(1, dt * rate);
    this.tilt = ap(this.tilt, st >= 1 ? 1 : 0, 0.6);
    this.mesoK = ap(this.mesoK, st >= 2 ? 1 : 0, 0.5);
    this.wall = ap(this.wall, st >= 2 ? 1 : 0, 0.4);
    this.funnel = st >= 3 ? Math.min(1, this.funnel + dt * (st === 3 ? 0.14 : 0.5)) : ap(this.funnel, 0, 1);
    this.rot += dt * (0.3 + this.mesoK * 0.8 + this.funnel * 2.5);

    const u = this.cloud.uniforms;
    u.uTime.value = t;
    u.uMeso.value = this.mesoK;
    u.uWall.value = this.wall;
    u.uFunnel.value = this.funnel;
    u.uRot.value = this.rot;

    this.shear.visible = st <= 1;
    this.rfd.visible = st === 3 || st === 4;

    // ---- horizontal vortex tube → tilted arch ----
    const tubeVis = clamp01(1 - this.mesoK * 1.2);
    for (let i = 0; i < TUBE_N; i++) {
      const p = this.td[i];
      p.ph += dt * 2.2;
      p.s += dt * 0.05;
      if (p.s > 1) p.s -= 2;
      const z = p.s * 16;
      const arch = Math.cos(p.s * Math.PI / 2) ** 2;
      const cy = 2.2 + this.tilt * 11 * arch;
      // 轴线切向 (y-z 平面内)
      const dydz = -this.tilt * 11 * Math.PI / 16 * Math.sin(p.s * Math.PI) / 2;
      const tz = 1 / Math.hypot(1, dydz), ty = dydz * tz;
      // 垂直于轴线的两个方向：x 轴 与 (y,z) 平面法向
      const nx = Math.cos(p.ph) * p.r;
      const nn = Math.sin(p.ph) * p.r;
      const x = nx;
      const y = cy + nn * tz;
      const zz = z - nn * ty;
      const k = 0.5 + 0.5 * Math.sin(p.ph);
      this.tube.set(i, x, Math.max(0.2, y), zz, 0.7, 0.55 + 0.4 * k, 0.85, 1.0, 0.75 * tubeVis);
    }
    this.tube.commit();

    // ---- mesocyclone spiral ----
    for (let i = 0; i < MESO_N; i++) {
      const p = this.md[i];
      p.y += dt * (3 + this.funnel * 3);
      const rr = p.r * (1 - 0.45 * this.funnel * clamp01(1 - p.y / BASE));
      p.th += dt * (2.5 / Math.max(rr, 1)) * (1 + this.funnel * 2);
      if (p.y > BASE + 10) { p.y = 0; p.th = rand(0, 6.28); p.r = rand(2, 9); }
      const a = this.mesoK * 0.5 * (1 - 0.8 * this.funnel) * Math.sin((p.y / (BASE + 10)) * Math.PI);
      this.meso.set(i, rr * Math.cos(p.th), p.y, rr * Math.sin(p.th), 0.4, 1.0, 0.85, 0.55, a);
    }
    this.meso.commit();

    // ---- debris ----
    const touch = clamp01((this.funnel - 0.85) / 0.15);
    for (let i = 0; i < DEBRIS_N; i++) {
      const p = this.dd[i];
      p.life -= dt;
      p.th += dt * (5 / Math.max(p.r, 0.6));
      p.r += dt * 0.9;
      p.y += dt * (1.2 + 1.5 / p.r);
      if (p.life <= 0) this.dd[i] = this._newDebris(false);
      const q = this.dd[i];
      const k = clamp01(q.life / 1.2);
      this.debris.set(i, q.r * Math.cos(q.th), q.y, q.r * Math.sin(q.th), 1.2 + q.r * 0.6, 0.42, 0.34, 0.26, 0.55 * touch * k, q.th);
    }
    this.debris.commit();
    for (let i = 0; i < this.cd.length; i++) {
      const c = this.cd[i];
      c.th += dt * (7 / Math.max(c.r, 0.5));
      c.y += dt * c.v;
      if (c.y > 10) { c.y = 0; c.r = rand(0.5, 3); }
      this.chips.set(i, c.r * Math.cos(c.th), c.y, c.r * Math.sin(c.th), 0.18, 0.25, 0.2, 0.15, touch * 0.9);
    }
    this.chips.commit();

    // rain
    for (let i = 0; i < this.rd.length; i++) {
      const r = this.rd[i];
      r.y -= r.v * dt * 0.6;
      if (r.y < 0) { r.y = 10; r.x = rand(14, 32); r.z = rand(-22, -2); }
      const o = i * 6;
      this.rainPos.set([r.x, r.y, r.z, r.x - 0.25, r.y + 1.4, r.z], o);
    }
    this.rainGeo.attributes.position.needsUpdate = true;
  }

  _vmax() { return 20 + this.mesoK * 15 + this.funnel * 70; }

  drawChart(ctx, w, h) {
    if (this.stage <= 1) {
      const f = frame(ctx, w, h, {
        x: [0, 30], y: [0, 3], xTicks: [0, 10, 20, 30], yTicks: [0, 1, 2, 3],
        xFmt: (v) => `${v}`, yFmt: (v) => `${v}km`, xLabel: '风速 m/s', pad: { l: 34, b: 18 },
      });
      const pts = [];
      for (let z = 0; z <= 3; z += 0.05) pts.push([f.X(4 + 22 * Math.pow(z / 3, 0.6)), f.Y(z)]);
      polyline(ctx, pts, C.cyan, 2.2);
      label(ctx, '近地面摩擦 → 风慢', f.X(9), f.Y(0.25), C.text);
      label(ctx, '高空风快', f.X(20), f.Y(2.7), C.text);
      label(ctx, '切变 ⇒ 空气绕水平轴滚动', f.x1 - 4, f.y0 - 10, C.orange, 'right');
      return;
    }
    const V = this._vmax(), Rc = 0.2 + (1 - this.funnel) * 1.6;
    const f = frame(ctx, w, h, {
      x: [0, 3], y: [0, 110], xTicks: [0, 1, 2, 3], yTicks: [0, 50, 100],
      xFmt: (v) => `${v}km`, yFmt: (v) => `${v}`, xLabel: '距中心', pad: { l: 30, b: 18 },
    });
    const pts = [];
    for (let r = 0; r <= 3; r += 0.02) pts.push([f.X(r), f.Y(r < Rc ? (V * r) / Rc : (V * Rc) / r)]);
    for (const [lvl, v] of [['EF1', 38], ['EF3', 61], ['EF5', 90]]) {
      polyline(ctx, [[f.x0, f.Y(v)], [f.x1, f.Y(v)]], 'rgba(255,140,120,0.3)', 1, [3, 3]);
      label(ctx, lvl, f.x1 - 2, f.Y(v) - 6, C.red, 'right');
    }
    polyline(ctx, pts, C.orange, 2.2);
    label(ctx, 'm/s', f.x0 + 3, f.y1 + 4, C.orange);
    label(ctx, `最大切向风 ≈ ${V.toFixed(0)} m/s · 核心半径 ${(Rc * 1000).toFixed(0)} m`, f.x1 - 4, f.y1 + 16, C.text, 'right');
  }

  getStatus() {
    const v = this._vmax();
    const ef = v >= 90 ? 'EF5' : v >= 74 ? 'EF4' : v >= 61 ? 'EF3' : v >= 50 ? 'EF2' : v >= 38 ? 'EF1' : v >= 29 ? 'EF0' : '—';
    return { label: '旋转最大风速', progress: clamp01(v / 105), text: `${v.toFixed(0)} m/s · ${this.funnel > 0.9 ? `龙卷 ${ef}` : this.mesoK > 0.5 ? '中气旋' : '水平涡管'}` };
  }
}
