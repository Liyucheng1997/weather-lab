import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, puffTexture, makeArrow, rand, clamp01, easeOut } from '../utils.js';

const LCL = 16;          // 抬升凝结高度
const VAPOR_N = 650;
const PUFF_N = 240;

export default class CloudScene extends SceneBase {
  static bloom = { strength: 0.35, radius: 0.7, threshold: 0.82 };
  static info = {
    title: '云的形成',
    subtitle: '热对流 · 绝热冷却 · 抬升凝结',
    steps: [
      '太阳加热地面，近地面空气变暖变轻，形成上升的热气泡（热对流）',
      '空气上升时膨胀降温——干绝热递减率约 10 ℃/km',
      '升至抬升凝结高度 (LCL) 时相对湿度达 100%，水汽在凝结核上凝结成直径约 0.01 mm 的云滴',
      '云底平坦，正是凝结高度所在；凝结释放潜热使云内更暖，推动云塔继续向上发展',
    ],
    note: '水汽本身是看不见的——演示中用淡蓝色粒子示意。真正可见的"云"，是无数悬浮的小水滴对阳光的散射。',
  };

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 52;
    this.camera.position.set(26, 18, 44);
    this.targetPos.set(0, 14, 0);
    this.controlCfg = { minDistance: 18, maxDistance: 120, maxPolarAngle: Math.PI * 0.52 };

    s.add(makeSky(0x2f66b8, 0xcfe6fa));
    s.fog = new THREE.Fog(0xbfd9ee, 120, 400);

    s.add(new THREE.HemisphereLight(0xbcd8ff, 0x6b7a5a, 0.95));
    const sun = new THREE.DirectionalLight(0xfff1d6, 1.6);
    sun.position.set(60, 70, -40);
    s.add(sun);
    this.sunDir = sun.position.clone().normalize();

    // sun glow sprite
    const sunSpr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: softTexture(), color: 0xfff2c8, transparent: true, opacity: 0.9,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    sunSpr.position.set(150, 170, -110);
    sunSpr.scale.setScalar(90);
    s.add(sunSpr);

    // ground
    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(220, 48),
      new THREE.MeshStandardMaterial({ color: 0x5f7c4c, roughness: 1 }),
    );
    ground.rotation.x = -Math.PI / 2;
    s.add(ground);

    // heated field patch
    this.hotMat = new THREE.MeshStandardMaterial({
      color: 0xb98a4a, roughness: 1, emissive: 0x552f08, emissiveIntensity: 0.4,
    });
    const hot = new THREE.Mesh(new THREE.CircleGeometry(9, 36), this.hotMat);
    hot.rotation.x = -Math.PI / 2;
    hot.position.y = 0.02;
    s.add(hot);

    // LCL indicator ring
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(17.5, 17.9, 72),
      new THREE.MeshBasicMaterial({ color: 0xdfeeff, transparent: true, opacity: 0.4, side: THREE.DoubleSide }),
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = LCL;
    s.add(ring);

    // updraft arrows
    this.arrows = [];
    for (let i = 0; i < 6; i++) {
      const a = makeArrow(0xffd9a0, 2.6);
      a.userData.phase = i / 6;
      a.userData.ang = rand(0, Math.PI * 2);
      a.userData.rad = rand(1.5, 4.5);
      s.add(a);
      this.arrows.push(a);
    }

    // heat shimmer near ground
    this.shimmer = this.addPoints(70, softTexture(), { blending: THREE.AdditiveBlending });
    this.shimmerData = [];
    for (let i = 0; i < 70; i++) {
      this.shimmerData.push({ x: rand(-8, 8), z: rand(-8, 8), y: rand(0, 4), v: rand(0.8, 1.8) });
    }

    // vapor particles
    this.vapor = this.addPoints(VAPOR_N, softTexture(), { blending: THREE.AdditiveBlending });
    this.vd = [];
    for (let i = 0; i < VAPOR_N; i++) this.vd.push(this._newVapor(true));

    // cloud puffs — cauliflower cluster with flat base
    this.puffs = this.addPoints(PUFF_N, puffTexture());
    this.puffs.points.renderOrder = 5;
    this.pd = [];
    const lobes = [];
    for (let i = 0; i < 13; i++) {
      const a = rand(0, Math.PI * 2), r = Math.pow(Math.random(), 0.6);
      lobes.push(new THREE.Vector3(
        Math.cos(a) * r * 8.5,
        rand(0.5, 1) * 6.5 * (1 - r * 0.55),
        Math.sin(a) * r * 6.5,
      ));
    }
    const cBot = new THREE.Color(0x93a6ba), cTop = new THREE.Color(0xffffff);
    for (let i = 0; i < PUFF_N; i++) {
      const lobe = lobes[Math.floor(Math.random() * lobes.length)];
      const off = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize()
        .multiplyScalar(Math.pow(Math.random(), 0.5) * 2.8);
      const rel = lobe.clone().add(off);
      rel.y = Math.max(rel.y, -2.2);
      const hFrac = clamp01((rel.y + 2.2) / 10);
      const col = cBot.clone().lerp(cTop, hFrac);
      const sunT = 0.5 + 0.5 * rel.clone().normalize().dot(this.sunDir);
      col.multiplyScalar(0.86 + 0.22 * sunT);
      this.pd.push({
        rel, col,
        base: rand(2.4, 5.2),
        rot: rand(0, Math.PI * 2),
        phase: rand(0, Math.PI * 2),
        growth: 0,
      });
    }
    // sort back-to-front-ish by height for nicer alpha layering
    this.pd.sort((a, b) => a.rel.y - b.rel.y);

    this.dev = 0; // 云的发展度

    this.addLabel('地面受热 · 空气变轻上升', 13, 3.2, 8, { worldH: 2.2 });
    this.addLabel('上升气流 · 膨胀降温', 7.5, 10.5, 3, { worldH: 2.2 });
    this.addLabel('抬升凝结高度 LCL —— 平坦云底', -19, LCL, 6, { worldH: 2.2 });
    this.addLabel('水汽凝结成云滴 · 积云发展', 14.5, 24, 2, { worldH: 2.2 });
  }

  _newVapor(scatter = false) {
    const a = rand(0, Math.PI * 2), r = Math.pow(Math.random(), 0.5) * 7;
    return {
      x: Math.cos(a) * r, z: Math.sin(a) * r,
      y: scatter ? rand(0.3, LCL) : rand(0.3, 1.5),
      v: rand(1.9, 3.4),
      seed: rand(0, 10),
      state: 0,       // 0 rising, 1 homing to puff
      target: -1,
    };
  }

  _pickPuff() {
    let best = -1, bestG = 2;
    for (let k = 0; k < 24; k++) {
      const i = Math.floor(Math.random() * PUFF_N);
      if (this.pd[i].growth < bestG) { bestG = this.pd[i].growth; best = i; }
    }
    return best;
  }

  reset() {
    for (const p of this.pd) p.growth = 0;
    for (let i = 0; i < VAPOR_N; i++) this.vd[i] = this._newVapor(true);
    this.dev = 0;
    this.t = 0;
  }

  update(dt) {
    super.update(dt);
    const t = this.t;

    this.hotMat.emissiveIntensity = 0.35 + 0.2 * Math.sin(t * 1.3);

    // arrows cycling upward in the thermal column
    for (const a of this.arrows) {
      const cyc = ((t * 0.11 + a.userData.phase) % 1);
      a.position.set(
        Math.cos(a.userData.ang + cyc * 2) * a.userData.rad,
        1 + cyc * (LCL - 2.5),
        Math.sin(a.userData.ang + cyc * 2) * a.userData.rad,
      );
      const fade = Math.sin(cyc * Math.PI);
      a.userData.mat.opacity = 0.5 * fade;
    }

    // shimmer
    for (let i = 0; i < 70; i++) {
      const p = this.shimmerData[i];
      p.y += p.v * dt;
      if (p.y > 4.5) { p.y = 0.1; p.x = rand(-8, 8); p.z = rand(-8, 8); }
      this.shimmer.set(i, p.x + Math.sin(t * 3 + i) * 0.2, p.y, p.z,
        0.8, 1.0, 0.75, 0.45, 0.09 * Math.sin((p.y / 4.5) * Math.PI));
    }
    this.shimmer.commit();

    // vapor
    const cloudCenter = { x: 0, y: 22, z: 0 };
    for (let i = 0; i < VAPOR_N; i++) {
      const p = this.vd[i];
      if (p.state === 0) {
        p.y += p.v * dt;
        p.x += Math.sin(t * 0.8 + p.seed) * dt * 0.6;
        p.z += Math.cos(t * 0.7 + p.seed * 1.3) * dt * 0.6;
        // thermal converges slightly toward axis
        p.x *= 1 - 0.03 * dt;
        p.z *= 1 - 0.03 * dt;
        if (p.y >= LCL) {
          p.state = 1;
          p.target = this._pickPuff();
        }
        const nearLCL = clamp01((p.y - 5) / (LCL - 5));
        const a = 0.05 + nearLCL * 0.22;
        this.vapor.set(i, p.x, p.y, p.z, 0.55 + nearLCL * 0.5, 0.75, 0.85, 1.0, a);
      } else {
        const pd = this.pd[p.target];
        const scaleY = 0.55 + 0.45 * this.dev;
        const tx = cloudCenter.x + pd.rel.x;
        const ty = cloudCenter.y + (pd.rel.y >= 0 ? pd.rel.y * scaleY : pd.rel.y);
        const tz = cloudCenter.z + pd.rel.z;
        const k = 1 - Math.exp(-dt * 2.8);
        p.x += (tx - p.x) * k; p.y += (ty - p.y) * k; p.z += (tz - p.z) * k;
        this.vapor.set(i, p.x, p.y, p.z, 1.1, 0.95, 0.98, 1.0, 0.3);
        const dx = tx - p.x, dy = ty - p.y, dz = tz - p.z;
        if (dx * dx + dy * dy + dz * dz < 0.6) {
          pd.growth = Math.min(1, pd.growth + 0.09);
          this.vd[i] = this._newVapor();
        }
      }
    }
    this.vapor.commit();

    // puffs
    let sum = 0;
    const scaleY = 0.55 + 0.45 * this.dev;
    for (let i = 0; i < PUFF_N; i++) {
      const p = this.pd[i];
      // convection self-amplifies once seeded (latent heat)
      if (p.growth > 0.12 && p.growth < 1) p.growth = Math.min(1, p.growth + dt * 0.006);
      sum += p.growth;
      const g = easeOut(p.growth);
      const y = cloudCenter.y + (p.rel.y >= 0 ? p.rel.y * scaleY : p.rel.y)
        + Math.sin(t * 0.4 + p.phase) * 0.25;
      const size = p.base * (0.25 + 0.75 * g) * (1 + 0.05 * Math.sin(t * 0.6 + p.phase));
      this.puffs.set(i,
        cloudCenter.x + p.rel.x + Math.sin(t * 0.3 + p.phase) * 0.2,
        Math.max(y, LCL + 0.7),
        cloudCenter.z + p.rel.z,
        size, p.col.r, p.col.g, p.col.b,
        0.78 * clamp01(g * 1.5), p.rot);
    }
    this.puffs.commit();
    this.dev = sum / PUFF_N;
  }

  getStatus() {
    return {
      label: '积云发展度',
      progress: this.dev,
      text: `${Math.round(this.dev * 100)} % · 云底高度 ≈ 1.6 km`,
    };
  }
}
