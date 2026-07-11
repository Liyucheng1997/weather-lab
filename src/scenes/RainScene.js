import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, puffTexture, makeArrow, rand, clamp01 } from '../utils.js';

const CLOUD_Y = 24;       // 云中心高度
const CLOUD_BASE = 19.5;  // 云底
const DROP_N = 150;       // 云内水滴数
const RAIN_N = 420;       // 环境雨丝
const HERO_N = 40;        // 大雨滴
const UPDRAFT = 1.6;      // 上升气流(演示单位)

const vt = (r) => 3.2 * Math.pow(r, 0.9);              // 末速度 ~ 半径
const dropSize = (r) => 0.3 + 1.9 * Math.sqrt(r / 0.6); // 视觉尺寸(夸大)

export default class RainScene extends SceneBase {
  static bloom = { strength: 0.35, radius: 0.6, threshold: 0.85 };
  static info = {
    title: '雨的形成',
    subtitle: '碰撞并合（暖雨过程）',
    steps: [
      '云滴极小（约 0.01 mm），下落末速度不到 1 cm/s，上升气流轻松把它们托在云中',
      '大小不同的云滴下落速度不同，追赶碰撞后并合成更大的水滴（碰并增长）',
      '水滴半径长到约 1 mm 时，末速度超过上升气流——重力获胜，坠出云底',
      '下落途中继续吞并小滴，最终以 5–9 m/s 的速度落地成雨',
    ],
    note: '一滴雨大约需要并吞一百万个云滴。中高纬度降水还常经历冰晶过程（Bergeron 过程）。演示中水滴尺寸被大幅夸大。',
  };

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
    this.groundMat = new THREE.MeshStandardMaterial({ color: 0x6d7c62, roughness: 0.95, metalness: 0 });
    const ground = new THREE.Mesh(new THREE.CircleGeometry(220, 48), this.groundMat);
    ground.rotation.x = -Math.PI / 2;
    s.add(ground);
    this.wet = 0;

    // dark rain cloud
    const PUFF_N = 240;
    this.puffs = this.addPoints(PUFF_N, puffTexture());
    this.pd = [];
    const cBot = new THREE.Color(0x49525f), cTop = new THREE.Color(0xe6ebf2);
    for (let i = 0; i < PUFF_N; i++) {
      const a = rand(0, Math.PI * 2), rr = Math.pow(Math.random(), 0.5);
      const rel = new THREE.Vector3(
        Math.cos(a) * rr * 13.5,
        rand(-1, 1) * 4.5 * (1 - rr * 0.4),
        Math.sin(a) * rr * 9,
      );
      rel.y = Math.max(rel.y, -4.2);
      const hFrac = clamp01((rel.y + 4.2) / 9);
      this.pd.push({
        rel, col: cBot.clone().lerp(cTop, hFrac),
        base: rand(2.6, 5.4), rot: rand(0, Math.PI * 2), phase: rand(0, Math.PI * 2),
      });
    }
    this.pd.sort((a, b) => a.rel.y - b.rel.y);
    for (let i = 0; i < PUFF_N; i++) {
      const p = this.pd[i];
      this.puffs.set(i, p.rel.x, CLOUD_Y + p.rel.y, p.rel.z, p.base,
        p.col.r, p.col.g, p.col.b, 0.5, p.rot);
    }
    this.puffs.commit();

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

    this.addLabel('上升气流托住小云滴', -15, 22, 6, { worldH: 2.2 });
    this.addLabel('碰撞并合 · 越并越大', 14, 26, 4, { worldH: 2.2 });
    this.addLabel('重力 > 上升气流 → 下落', 13, 15, 3, { worldH: 2.2 });
    this.addLabel('雨滴落地 ≈ 5–9 m/s', -14, 4, 8, { worldH: 2.2 });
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

    // cloud churn
    for (let i = 0; i < this.pd.length; i++) {
      const p = this.pd[i];
      this.puffs.pos[i * 3] = p.rel.x + Math.sin(t * 0.3 + p.phase) * 0.35;
      this.puffs.pos[i * 3 + 1] = CLOUD_Y + p.rel.y + Math.sin(t * 0.45 + p.phase) * 0.3;
    }
    this.puffs.geo.attributes.position.needsUpdate = true;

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
    const wc = new THREE.Color(0x6d7c62).lerp(new THREE.Color(0x545f55), this.wet);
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

  getStatus() {
    const mm = this.maxR.toFixed(2);
    return {
      label: '最大水滴半径',
      progress: clamp01(this.maxR / 1.0),
      text: `${mm} mm · 降雨强度 ${Math.round(this.intensity * 100)} %`,
    };
  }
}
