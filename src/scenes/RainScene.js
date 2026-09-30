import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, makeArrow, rand, clamp01, farmlandTexture, makeGround, makeTrees } from '../utils.js';
import { VolumeCloud } from '../lib/volume.js';
import { frame, polyline, label, dot, C } from '../lib/chart.js';

const CLOUD_Y = 24;       // 云中心高度
const CLOUD_BASE = 19.5;  // 云底
const DROP_N = 150;       // 云内水滴数
const RAIN_N = 420;       // 环境雨丝
const HERO_N = 40;        // 大雨滴
const UPDRAFT = 1.6;      // 上升气流(演示单位)

const vt = (r) => 3.2 * Math.pow(r, 0.9);              // 末速度 ~ 半径 (演示单位)
/** 真实末速度 (m/s)，r 为半径 mm：斯托克斯区 → 线性区 → 大滴饱和 */
const vtReal = (r) => (r < 0.066 ? 121 * r * r : r < 0.6 ? 8 * r : 9.65 - 10.3 * Math.exp(-1.2 * r));
const R_CRIT = Math.pow(UPDRAFT / 3.2, 1 / 0.9);        // 末速度 = 上升气流 的临界半径

const RAIN_CLOUD_GLSL = /* glsl */ `
  float density(vec3 p) {
    vec3 q = p - vec3(0.0, ${CLOUD_BASE.toFixed(1)}, 0.0);
    q.y = max(q.y, 0.0);
    float sd = sdEllipsoid(q, vec3(16.0, 15.0, 12.0));
    sd = smin(sd, sdEllipsoid(q - vec3(-9.0, 0.0, 3.0), vec3(9.0, 9.0, 7.0)), 2.5);
    sd = smin(sd, sdEllipsoid(q - vec3(4.0, 7.0, -2.0), vec3(9.0, 11.0, 8.0)), 3.0);
    if (sd > 5.0 || p.y < ${CLOUD_BASE.toFixed(1)}) return 0.0;
    vec3 w = p * 0.07 + vec3(uTime * 0.004, -uTime * 0.012, 0.0);
    float n = shapeNoise(w);
    float d = -sd + (n - 0.5) * 6.0;
    if (d <= 0.0) return 0.0;
    float dn = detailNoise(p * 0.18 + vec3(0.0, -uTime * 0.03, 0.0));
    d = d * 0.6 - dn * 1.2 * (1.0 - saturate(d * 0.25));
    d *= saturate((p.y - ${CLOUD_BASE.toFixed(1)}) * 1.2);
    return clamp(d, 0.0, 3.0);
  }
`;
const dropSize = (r) => 0.3 + 1.9 * Math.sqrt(r / 0.6); // 视觉尺寸(夸大)

export default class RainScene extends SceneBase {
  static bloom = { strength: 0.35, radius: 0.6, threshold: 0.85 };
  static info = {
    title: '雨的形成',
    subtitle: '暖云降水 · 碰撞并合',
    note: '一滴直径 2 mm 的雨滴，大约由一百万个云滴并合而成。热带的"暖云"可以只靠碰并下雨；中高纬度的降水大多还经历冰晶过程(见"雪·冻雨·冰雹")。演示中水滴尺寸被大幅夸大。',
  };
  static chart = { title: '水滴末速度 vs 半径 (对数坐标)', h: 160 };
  static stages = [
    {
      title: '云滴太小，被上升气流托住',
      text: '云滴半径只有约 0.01 mm，下落末速度约 1 cm/s，而积云中的上升气流有 1–5 m/s，所以云滴会一直悬浮在云里。单靠水汽凝结，云滴长大得非常慢——要长成雨滴得花上几天。',
      cam: [16, 27, 30], target: [0, 24, 0], dur: 12,
    },
    {
      title: '碰撞并合：大滴吞并小滴',
      text: '少数稍大的云滴下落得快一些，追上并吞并下方的小云滴(碰并)。越大下落越快，扫过的空间越多，长得也越快——这是一个正反馈过程，几十分钟就能把一小部分云滴变成毛毛雨滴。',
      cam: [9, 25, 22], target: [0, 24, 0], dur: 13,
    },
    {
      title: '重力胜出：坠出云底',
      text: '当水滴半径长到约 0.5 mm 时，末速度超过上升气流速度(图中虚线)——重力"赢了"，水滴开始下落并坠出平坦的云底。',
      cam: [20, 17, 38], target: [0, 17, 0], dur: 11,
    },
    {
      title: '落地成雨',
      text: '雨滴在下落途中继续吞并小滴，大雨滴末速度可达 9 m/s。直径超过约 5 mm 的雨滴会被气流压扁、破碎成小雨滴，所以雨滴不会无限长大，也不是"泪滴形"，而更像个小馒头。',
      cam: [24, 7, 36], target: [0, 6, 0], dur: 11,
    },
  ];


  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.position.set(20, 16, 42);
    this.targetPos.set(0, 14, 0);
    this.controlCfg = { minDistance: 15, maxDistance: 110, maxPolarAngle: Math.PI * 0.52 };

    s.add(makeSky(0x5a6d88, 0xb9c4d4));
    s.fog = new THREE.Fog(0xa8b4c4, 110, 380);
    s.add(new THREE.HemisphereLight(0xafc2d8, 0x55604f, 1.5));
    const dir = new THREE.DirectionalLight(0xd8dee8, 1.1);
    dir.position.set(40, 80, 20);
    s.add(dir);

    // ground (gets wet over time)
    const ground = makeGround({ radius: 220, flat: 90, hill: 14, texture: farmlandTexture({ world: 440, seed: 17 }) });
    this.groundMat = ground.material;
    s.add(ground);
    s.add(makeTrees(300, { radius: 80, avoid: 12, seed: 3 }));
    this.wet = 0;

    // rain-producing cumulus (volumetric)
    this.cloud = new VolumeCloud({
      min: [-30, CLOUD_BASE - 0.2, -22], max: [30, CLOUD_BASE + 20, 22],
      density: RAIN_CLOUD_GLSL,
      sunDir: [40, 80, 20], sunIntensity: 1.2, ambTop: 0xaab6c6, ambBottom: 0x2e3540,
      sigma: 0.55, lightStep: 0.8, steps: 64, lightSteps: 5, minStep: 0.3,
    });
    this.scene.add(this.cloud.mesh);

    // in-cloud droplets (visible through the cloud)
    this.drops = this.addPoints(DROP_N, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.drops.points.renderOrder = 20;
    this.dd = [];
    for (let i = 0; i < DROP_N; i++) this.dd.push(this._newDroplet());

    // updraft arrows inside cloud
    this.arrows = [];
    for (let i = 0; i < 5; i++) {
      const a = makeArrow(0x9fd4ff, 2.2);
      a.userData.phase = i / 5;
      a.userData.x = rand(-8, 8);
      a.userData.z = rand(-5, 5);
      s.add(a);
      this.arrows.push(a);
    }

    // ambient rain (line segments)
    this.rainGeo = new THREE.BufferGeometry();
    this.rainPos = new Float32Array(RAIN_N * 6);
    this.rainCol = new Float32Array(RAIN_N * 6);
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rainGeo.setAttribute('color', new THREE.BufferAttribute(this.rainCol, 3));
    const rainMat = new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, opacity: 0.6, depthWrite: false,
    });
    this.rainLines = new THREE.LineSegments(this.rainGeo, rainMat);
    this.rainLines.frustumCulled = false;
    s.add(this.rainLines);
    this.rd = [];
    for (let i = 0; i < RAIN_N; i++) {
      this.rd.push({ x: rand(-14, 14), y: rand(0, CLOUD_BASE), z: rand(-10, 10), v: rand(9, 13), active: false });
    }
    this.intensity = 0;

    // hero raindrops (bright, splash on impact)
    this.heroGeo = new THREE.BufferGeometry();
    this.heroPos = new Float32Array(HERO_N * 6);
    this.heroGeo.setAttribute('position', new THREE.BufferAttribute(this.heroPos, 3));
    this.heroLines = new THREE.LineSegments(this.heroGeo, new THREE.LineBasicMaterial({
      color: 0xeaf4ff, transparent: true, opacity: 0.95, depthWrite: false,
    }));
    this.heroLines.frustumCulled = false;
    s.add(this.heroLines);
    this.heroes = [];

    // splash rings (instanced)
    const SPLASH_N = 60;
    this.splashN = SPLASH_N;
    this.splash = new THREE.InstancedMesh(
      new THREE.RingGeometry(0.55, 0.72, 26),
      new THREE.MeshBasicMaterial({
        color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending,
        depthWrite: false, side: THREE.DoubleSide,
      }),
      SPLASH_N,
    );
    this.splash.frustumCulled = false;
    const black = new THREE.Color(0x000000);
    for (let i = 0; i < SPLASH_N; i++) this.splash.setColorAt(i, black);
    s.add(this.splash);
    this.splashes = [];
    this._qFlat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0));
    this._m4 = new THREE.Matrix4();
    this._v3 = new THREE.Vector3();

    this.maxR = 0.05;

    this.addLabel('上升气流托住小云滴', -13, 27, 8, { worldH: 2.2, stages: [0] });
    this.addLabel('碰撞并合 · 越并越大', 10, 28, 6, { worldH: 2.2, stages: [1] });
    this.addLabel('重力 > 上升气流 → 下落', 13, 16, 3, { worldH: 2.2, stages: [2] });
    this.addLabel('平坦云底', -16, CLOUD_BASE, 8, { worldH: 2, stages: [2] });
    this.addLabel('雨滴落地 ≈ 5–9 m/s', -12, 4, 8, { worldH: 2.2, stages: [3] });
  }

  _newDroplet() {
    const a = rand(0, Math.PI * 2), rr = Math.pow(Math.random(), 0.5);
    return {
      x: Math.cos(a) * rr * 10, y: CLOUD_Y + rand(-2.5, 2.5), z: Math.sin(a) * rr * 6.5,
      r: rand(0.02, 0.07) + (Math.random() < 0.08 ? rand(0.03, 0.09) : 0),  // mm, 少数大滴领跑
      luck: rand(0.6, 1.5),   // 碰并效率差异
      seed: rand(0, 10),
    };
  }

  reset() {
    for (let i = 0; i < DROP_N; i++) this.dd[i] = this._newDroplet();
    this.heroes.length = 0;
    this.splashes.length = 0;
    this.intensity = 0;
    this.wet = 0;
    this.maxR = 0.05;
    this.t = 0;
  }

  update(dt) {
    super.update(dt);
    const t = this.t;

    this.cloud.uniforms.uTime.value = t;

    // arrows
    for (const a of this.arrows) {
      const cyc = (t * 0.13 + a.userData.phase) % 1;
      a.position.set(a.userData.x, CLOUD_Y - 4 + cyc * 7, a.userData.z);
      a.userData.mat.opacity = 0.4 * Math.sin(cyc * Math.PI);
    }

    // ---- collision–coalescence sim ----
    const dd = this.dd;
    let maxR = 0;
    for (let i = 0; i < DROP_N; i++) {
      const p = dd[i];
      if (p.r > maxR) maxR = p.r;
      const fall = vt(p.r);
      // 连续收集方程：大滴以末速差清扫小滴, dR/dt ∝ E·v(R)；小滴靠凝结缓慢增长
      const ramp = clamp01((p.r - 0.08) / 0.08);
      p.r = Math.min(1.5, p.r + dt * (0.0015 + 0.033 * p.luck * ramp * fall));
      p.y += (UPDRAFT - fall) * dt;
      p.x += Math.sin(t * 0.9 + p.seed) * dt * 1.4;
      p.z += Math.cos(t * 0.8 + p.seed * 1.7) * dt * 1.1;
      // keep inside cloud while small
      if (p.y > CLOUD_Y + 3.2) p.y = CLOUD_Y + 3.2;
      const rr = Math.hypot(p.x / 10.5, p.z / 7);
      if (rr > 1) { p.x *= 0.985; p.z *= 0.985; }

      // gravity wins → becomes a hero raindrop
      if (fall > UPDRAFT * 1.05 && p.y < CLOUD_BASE + 0.5) {
        if (this.heroes.length < HERO_N) {
          this.heroes.push({ x: p.x, y: p.y, z: p.z, r: p.r, v: 6 + vt(p.r) * 2 });
        }
        this.intensity = Math.min(1, this.intensity + 0.06);
        dd[i] = this._newDroplet();
        continue;
      }
    }
    this.maxR = this.maxR * 0.97 + maxR * 0.03;

    // pairwise merges (small n, fine on CPU)
    for (let i = 0; i < DROP_N; i++) {
      const a = dd[i];
      if (a.merged) continue;
      for (let j = i + 1; j < DROP_N; j++) {
        const b = dd[j];
        if (b.merged) continue;
        const dx = a.x - b.x, dy = a.y - b.y, dz = a.z - b.z;
        const thr = (dropSize(a.r) + dropSize(b.r)) * 0.22;
        if (dx * dx + dy * dy + dz * dz < thr * thr) {
          // volume conservation: r³ adds
          const big = a.r >= b.r ? a : b;
          const small = a.r >= b.r ? b : a;
          big.r = Math.cbrt(big.r ** 3 + small.r ** 3);
          const idx = dd.indexOf(small);
          dd[idx] = this._newDroplet();  // condensation keeps supplying small droplets
          break;
        }
      }
    }

    for (let i = 0; i < DROP_N; i++) {
      const p = dd[i];
      const bright = clamp01(p.r / 0.6);
      this.drops.set(i, p.x, p.y, p.z, dropSize(p.r) * 1.15,
        0.45 + bright * 0.5, 0.68 + bright * 0.3, 1.0,
        0.5 + bright * 0.45);
    }
    this.drops.commit();

    // ---- hero raindrops ----
    this.heroPos.fill(0);
    for (let i = this.heroes.length - 1; i >= 0; i--) {
      const h = this.heroes[i];
      h.y -= h.v * dt;
      if (h.y <= 0) {
        this._spawnSplash(h.x, h.z, 1.4);
        this.wet = Math.min(1, this.wet + 0.02);
        this.heroes.splice(i, 1);
        continue;
      }
      const len = 0.5 + h.v * 0.07;
      const o = i * 6;
      this.heroPos[o] = h.x; this.heroPos[o + 1] = h.y; this.heroPos[o + 2] = h.z;
      this.heroPos[o + 3] = h.x; this.heroPos[o + 4] = h.y + len; this.heroPos[o + 5] = h.z;
    }
    this.heroGeo.attributes.position.needsUpdate = true;

    // ---- ambient rain ----
    this.intensity = Math.max(0, this.intensity - dt * 0.005);
    const activeN = Math.floor(RAIN_N * this.intensity);
    for (let i = 0; i < RAIN_N; i++) {
      const p = this.rd[i];
      const on = i < activeN;
      if (on) {
        p.y -= p.v * dt;
        if (p.y < 0) {
          p.y = CLOUD_BASE - rand(0, 3);
          p.x = rand(-14, 14); p.z = rand(-10, 10);
          if (Math.random() < 0.08) this._spawnSplash(p.x, p.z, 0.7);
        }
      }
      const o = i * 6;
      const len = on ? 0.45 + p.v * 0.05 : 0;
      this.rainPos[o] = p.x; this.rainPos[o + 1] = p.y; this.rainPos[o + 2] = p.z;
      this.rainPos[o + 3] = p.x; this.rainPos[o + 4] = p.y + len; this.rainPos[o + 5] = p.z;
      const c = on ? 0.9 : 0;
      this.rainCol[o] = c * 0.82; this.rainCol[o + 1] = c * 0.9; this.rainCol[o + 2] = c;
      this.rainCol[o + 3] = c * 0.5; this.rainCol[o + 4] = c * 0.55; this.rainCol[o + 5] = c * 0.62;
    }
    this.rainGeo.attributes.position.needsUpdate = true;
    this.rainGeo.attributes.color.needsUpdate = true;

    // ---- splashes ----
    for (let i = this.splashes.length - 1; i >= 0; i--) {
      const sp = this.splashes[i];
      sp.t += dt;
      if (sp.t >= sp.life) { sp.dead = true; this.splashes.splice(i, 1); this._writeSplash(sp.slot, 0, 0, 0, 0); continue; }
      const pr = sp.t / sp.life;
      this._writeSplash(sp.slot, sp.x, sp.z, sp.scale * (0.2 + pr * 1.3), (1 - pr) * 0.9);
    }
    this.splash.instanceMatrix.needsUpdate = true;
    if (this.splash.instanceColor) this.splash.instanceColor.needsUpdate = true;

    // wet ground
    const wc = new THREE.Color(0xffffff).lerp(new THREE.Color(0x8a939a), this.wet);
    this.groundMat.color.copy(wc);
    this.groundMat.roughness = 0.95 - this.wet * 0.55;
    this.groundMat.metalness = this.wet * 0.25;
  }

  _spawnSplash(x, z, scale) {
    let slot = -1;
    const used = new Set(this.splashes.map((s) => s.slot));
    for (let i = 0; i < this.splashN; i++) if (!used.has(i)) { slot = i; break; }
    if (slot < 0) return;
    this.splashes.push({ x, z, scale, t: 0, life: 0.55, slot });
  }

  _writeSplash(slot, x, z, scale, bright) {
    this._m4.compose(
      this._v3.set(x, 0.06, z),
      this._qFlat,
      new THREE.Vector3(Math.max(scale, 0.001), Math.max(scale, 0.001), 1),
    );
    this.splash.setMatrixAt(slot, this._m4);
    this.splash.setColorAt(slot, new THREE.Color(bright, bright, bright));
  }

  drawChart(ctx, w, h) {
    const lx = (r) => Math.log10(r);
    const f = frame(ctx, w, h, {
      x: [lx(0.005), lx(3)], y: [0, 10], xTicks: [lx(0.01), lx(0.1), lx(1)], yTicks: [0, 5, 10],
      xFmt: (v) => `${+(10 ** v).toFixed(2)}mm`, yFmt: (v) => `${v}`, pad: { l: 26, b: 18 },
    });
    const { X, Y } = f;
    const pts = [];
    for (let e = -2.3; e <= 0.48; e += 0.02) pts.push([X(e), Y(vtReal(10 ** e))]);
    polyline(ctx, pts, C.cyan, 2);
    const up = vtReal(R_CRIT);
    polyline(ctx, [[f.x0, Y(up)], [f.x1, Y(up)]], C.orange, 1.4, [4, 3]);
    label(ctx, `上升气流 ≈ ${up.toFixed(1)} m/s`, f.x0 + 4, Y(up) - 8, C.orange);
    label(ctx, '悬浮', X(lx(0.012)), Y(up) + 10, C.dim);
    label(ctx, '下落 ↓', X(lx(1.2)), Y(up) + 10, C.dim);
    label(ctx, 'm/s', f.x0 + 3, f.y1 + 4, C.cyan);
    for (const p of this.dd) {
      const r = Math.max(0.006, p.r);
      dot(ctx, X(lx(r)), Y(vtReal(r)), 2, 'rgba(255,255,255,0.75)');
    }
  }

  getStatus() {
    const mm = this.maxR.toFixed(2);
    return {
      label: '最大水滴半径',
      progress: clamp01(this.maxR / 1.0),
      text: `${mm} mm · 降雨强度 ${Math.round(this.intensity * 100)} %`,
    };
  }
}
