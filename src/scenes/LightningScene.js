import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, glyphTexture, rand, clamp01 } from '../utils.js';
import { VolumeCloud } from '../lib/volume.js';
import { frame, polyline, label, C } from '../lib/chart.js';

const CB_GLSL = /* glsl */ `
  float density(vec3 p) {
    float y = p.y;
    float r = length(p.xz * vec2(1.0, 1.15));
    float R = 12.0 + 1.5 * sin(y * 0.25) - 2.5 * smoothstep(30.0, 38.0, y);
    float tower = smoothstep(R, R - 4.0, r) * smoothstep(15.0, 16.2, y) * (1.0 - smoothstep(36.0, 40.0, y));
    float anvil = smoothstep(35.0, 38.0, y) * (1.0 - smoothstep(41.5, 44.0, y + r * 0.03))
                * smoothstep(27.0, 17.0, length((p.xz - vec2(5.0, 0.0)) * vec2(0.85, 1.3)));
    float d = max(tower, anvil);
    if (d < 0.01) return 0.0;
    float n = shapeNoise(p * 0.06 + vec3(0.0, -uTime * 0.02, 0.0));
    float dn = detailNoise(p * 0.17 + vec3(0.0, -uTime * 0.05, 0.0));
    float c = saturate(remap(n, 1.0 - d * 0.85, 1.0, 0.0, 1.0));
    return clamp((c - dn * 0.3 * (1.0 - c)) * 2.4, 0.0, 3.0);
  }
`;

const GRAUPEL_N = 90;   // 霰粒(下沉、带负电)
const ICE_N = 140;      // 冰晶(上升、带正电)
const GLYPH_N = 26;

export default class LightningScene extends SceneBase {
  static bloom = { strength: 0.65, radius: 0.5, threshold: 0.85 };
  static info = {
    title: '雷电的形成',
    subtitle: '起电 · 电荷分离 · 击穿放电',
    note: '闪电通道温度可达 30000 ℃，是太阳表面的 5 倍；空气受热瞬间膨胀产生冲击波，就是雷声。光速远大于声速，看到闪电后数秒数再除以 3，约等于闪电离你的公里数。演示中先导速度被大幅放慢。',
  };
  static chart = { title: '云底电场强度', h: 150 };
  static stages = [
    {
      title: '冰晶与霰粒碰撞起电',
      text: '积雨云内上升气流可达每秒数十米。在 −10 ~ −20 ℃ 的区域，被托起的小冰晶与下沉的软雹(霰粒)不断碰撞，碰撞时电荷发生转移：冰晶多带正电，霰粒多带负电(非感应起电机制)。',
      cam: [16, 26, 34], target: [0, 26, 0], dur: 12,
    },
    {
      title: '电荷分离：云内"电池"',
      text: '轻的冰晶被上升气流送到云顶，重的霰粒沉在云的中下部，于是云顶为正电荷区、云中下部为负电荷区——一朵积雨云就像一块巨大的电池，电荷量可达数十库仑。',
      cam: [30, 26, 58], target: [0, 24, 0], dur: 12,
    },
    {
      title: '地面感应 · 电场增强',
      text: '云底的负电荷在地面感应出正电荷，高耸的树木、建筑物尖端电荷更集中。云地之间的电场不断增强，达到每米数十万伏。云内也会先发生很多次"云闪"，把云层从内部照亮。',
      cam: [34, 12, 60], target: [0, 12, 0], dur: 12,
    },
    {
      title: '梯级先导向下开路',
      text: '当局部电场足以电离空气，一条微弱的"梯级先导"从云底出发，以每步约 50 m、每秒约 20 万米的速度曲折分叉地向下摸索，同时地面尖端也向上伸出迎面先导。',
      cam: [24, 12, 50], target: [0, 10, 0], dur: 10,
    },
    {
      title: '回击：闪电与雷声',
      text: '先导与迎面先导相接的瞬间，通道接通，巨大的回击电流(约 3 万安培)从地面沿通道冲回云中，这就是我们看到的耀眼闪电。一次闪电常有 3–4 次回击，所以看上去会"闪烁"。',
      cam: [26, 18, 62], target: [0, 16, 0], dur: 10,
    },
  ];


  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.position.set(24, 20, 58);
    this.targetPos.set(0, 18, 0);
    this.controlCfg = { minDistance: 20, maxDistance: 150, maxPolarAngle: Math.PI * 0.52 };

    this.sky = makeSky(0x0b1226, 0x2a3a55, { exponent: 1.2 });
    s.add(this.sky);

    s.fog = new THREE.Fog(0x131a2c, 130, 420);
    this.hemi = new THREE.HemisphereLight(0x3a4a6a, 0x11151d, 0.55);
    s.add(this.hemi);

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(240, 48),
      new THREE.MeshStandardMaterial({ color: 0x1b222d, roughness: 0.9 }),
    );
    ground.rotation.x = -Math.PI / 2;
    s.add(ground);

    // ---- cumulonimbus (volumetric, lit by lightning) ----
    this.cloud = new VolumeCloud({
      min: [-32, 14.5, -24], max: [36, 46, 24], density: CB_GLSL,
      sunDir: [0.3, 1, 0.4], sunColor: 0x6a7fae, sunIntensity: 0.55, ambTop: 0x2a3550, ambBottom: 0x0b0f18,
      sigma: 0.7, lightStep: 0.9, steps: 64, lightSteps: 4, minStep: 0.35,
    });
    this.cloud.uniforms.uGlowCol.value.set(0xb8ccff);
    s.add(this.cloud.mesh);
    this.efield = [];
    this.icT = 0;

    // ---- graupel & ice crystals inside cloud ----
    this.grains = this.addPoints(GRAUPEL_N + ICE_N, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.grains.points.renderOrder = 20;
    this.gd = [];
    for (let i = 0; i < GRAUPEL_N; i++) {
      this.gd.push({ x: rand(-7, 7), y: rand(17, 36), z: rand(-5, 5), vy: rand(-3.6, -2.2), seed: rand(0, 9), ice: false });
    }
    for (let i = 0; i < ICE_N; i++) {
      this.gd.push({ x: rand(-7, 7), y: rand(17, 36), z: rand(-5, 5), vy: rand(1.8, 3.2), seed: rand(0, 9), ice: true });
    }

    // collision sparks
    this.sparks = this.addPoints(40, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.sparks.points.renderOrder = 21;
    this.sd = [];
    for (let i = 0; i < 40; i++) this.sd.push({ life: 0 });

    // ---- charge glyphs (front overlay, diagram style) ----
    this.plus = this.addPoints(GLYPH_N, glyphTexture('+', '#ffb35c'), { blending: THREE.AdditiveBlending, depthTest: false });
    this.minus = this.addPoints(GLYPH_N, glyphTexture('−', '#6fd2ff'), { blending: THREE.AdditiveBlending, depthTest: false });
    this.gplus = this.addPoints(GLYPH_N, glyphTexture('+', '#ffd27f'), { blending: THREE.AdditiveBlending, depthTest: false });
    this.plus.points.renderOrder = this.minus.points.renderOrder = this.gplus.points.renderOrder = 30;
    this.glyphPos = { plus: [], minus: [], gplus: [] };
    for (let i = 0; i < GLYPH_N; i++) {
      const a = rand(0, Math.PI * 2), rr = Math.pow(Math.random(), 0.6);
      this.glyphPos.plus.push({ x: Math.cos(a) * rr * 12, y: rand(34, 41), z: Math.sin(a) * rr * 5 + 6 });
      const a2 = rand(0, Math.PI * 2), rr2 = Math.pow(Math.random(), 0.6);
      this.glyphPos.minus.push({ x: Math.cos(a2) * rr2 * 8, y: rand(15.5, 19.5), z: Math.sin(a2) * rr2 * 4 + 6 });
      this.glyphPos.gplus.push({ x: rand(-13, 13), y: 0.7 + Math.random() * 0.6, z: rand(-6, 10) });
    }

    // ---- bolt materials ----
    this.matCore = new LineMaterial({
      color: 0xf2f6ff, linewidth: 3.5, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.matGlow = new LineMaterial({
      color: 0x7fa8ff, linewidth: 9, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.matBr = new LineMaterial({
      color: 0xdbe6ff, linewidth: 3, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.matBrGlow = new LineMaterial({
      color: 0x7fa8ff, linewidth: 10, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    });
    this.lineMats = [this.matCore, this.matGlow, this.matBr, this.matBrGlow];
    this.boltGroup = new THREE.Group();
    this.boltGroup.visible = false;
    s.add(this.boltGroup);
    this.geoMain = null;
    this.geoBr = null;

    // strike lights
    this.strikeLight = new THREE.PointLight(0xbcd4ff, 0, 160, 1.8);
    this.cloudLight = new THREE.PointLight(0x9fbaff, 0, 120, 1.6);
    s.add(this.strikeLight, this.cloudLight);

    // state
    this.charge = 0.15;
    this.phase = 'charge';
    this.pt = 0;
    this.mainSegN = 0;
    this.brSegN = 0;

    this.addLabel('冰晶↑ 与 霰粒↓ 碰撞起电', 15, 27, 8, { worldH: 2.4, stages: [0] });
    this.addLabel('正电荷区 (云顶)', -17, 39, 6, { worldH: 2.4, stages: [1, 2] });
    this.addLabel('负电荷区 (云底)', -14, 17, 7, { worldH: 2.4, stages: [1, 2] });
    this.addLabel('地面感应正电荷', 16, 2, 10, { worldH: 2.4, stages: [2] });
    this.addLabel('梯级先导 ↓', 9, 9, 6, { worldH: 2.2, stages: [3] });
    this.addLabel('回击 ~30000 ℃', 9, 7, 6, { worldH: 2.2, stages: [4] });
  }

  onStage(i) {
    // 跳到放电步骤时让电荷迅速积满
    if (i >= 3 && this.phase === 'charge') this.charge = Math.max(this.charge, 0.93);
  }

  drawChart(ctx, w, h) {
    const f = frame(ctx, w, h, {
      x: [0, 240], y: [0, 400], xTicks: [], yTicks: [0, 200, 400], yFmt: (v) => `${v}`,
      pad: { l: 30, b: 10 },
    });
    polyline(ctx, [[f.x0, f.Y(300)], [f.x1, f.Y(300)]], 'rgba(255,120,110,0.6)', 1, [4, 3]);
    label(ctx, '空气击穿 (先导起始)', f.x1 - 3, f.Y(300) - 7, C.red, 'right');
    const n = this.efield.length;
    const pts = this.efield.map((v, i) => [f.X(240 - n + i), f.Y(v * 300)]);
    polyline(ctx, pts, C.yellow, 2);
    label(ctx, 'kV/m', f.x0 + 3, f.y1 + 4, C.yellow);
  }

  onResize(w, h, dpr) {
    super.onResize(w, h, dpr);
    for (const m of this.lineMats) m.resolution.set(w * dpr, h * dpr);
  }

  reset() {
    this.charge = 0.15;
    this.phase = 'charge';
    this.boltGroup.visible = false;
    this.t = 0;
  }

  /* ---- bolt generation: midpoint displacement + branches ---- */
  _midline(a, b, depth, rough) {
    let pts = [a.clone(), b.clone()];
    for (let d = 0; d < depth; d++) {
      const next = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], q = pts[i + 1];
        const mid = p.clone().add(q).multiplyScalar(0.5);
        const len = p.distanceTo(q);
        mid.x += (Math.random() - 0.5) * rough * len;
        mid.z += (Math.random() - 0.5) * rough * len;
        mid.y += (Math.random() - 0.5) * rough * len * 0.35;
        next.push(p, mid);
      }
      next.push(pts[pts.length - 1]);
      pts = next;
    }
    return pts;
  }

  _genBolt() {
    const start = new THREE.Vector3(rand(-5, 5), 15.5, rand(-3, 3));
    const end = new THREE.Vector3(start.x + rand(-8, 8), 0, start.z + rand(-6, 6));
    this.strikePos = end;
    const main = this._midline(start, end, 6, 0.55);

    const mainArr = [];
    for (let i = 0; i < main.length - 1; i++) {
      mainArr.push(main[i].x, main[i].y, main[i].z, main[i + 1].x, main[i + 1].y, main[i + 1].z);
    }

    const brArr = [];
    const brSegs = [];
    const nBr = 4 + Math.floor(Math.random() * 3);
    for (let k = 0; k < nBr; k++) {
      const idx = Math.floor(main.length * rand(0.15, 0.7));
      const p = main[idx];
      const dir = new THREE.Vector3(rand(-1, 1), -rand(0.6, 1.4), rand(-1, 1)).normalize();
      const len = Math.min(p.y * 0.8, rand(4, 9));
      const endB = p.clone().addScaledVector(dir, len);
      endB.y = Math.max(endB.y, 0.5);
      const bpts = this._midline(p, endB, 4, 0.55);
      for (let i = 0; i < bpts.length - 1; i++) {
        brSegs.push({ y: bpts[i].y, seg: [bpts[i], bpts[i + 1]] });
      }
    }
    brSegs.sort((a, b) => b.y - a.y);
    for (const bs of brSegs) {
      brArr.push(bs.seg[0].x, bs.seg[0].y, bs.seg[0].z, bs.seg[1].x, bs.seg[1].y, bs.seg[1].z);
    }

    // rebuild geometries
    this.boltGroup.clear();
    if (this.geoMain) this.geoMain.dispose();
    if (this.geoBr) this.geoBr.dispose();
    this.geoMain = new LineSegmentsGeometry();
    this.geoMain.setPositions(mainArr);
    this.geoBr = new LineSegmentsGeometry();
    this.geoBr.setPositions(brArr.length ? brArr : [0, -5, 0, 0, -5.1, 0]);
    this.mainSegN = mainArr.length / 6;
    this.brSegN = brArr.length / 6;

    this.boltGroup.add(
      new LineSegments2(this.geoMain, this.matGlow),
      new LineSegments2(this.geoMain, this.matCore),
      new LineSegments2(this.geoBr, this.matBrGlow),
      new LineSegments2(this.geoBr, this.matBr),
    );
    this.boltGroup.visible = true;
  }

  update(dt) {
    super.update(dt);
    const t = this.t;

    this.cloud.uniforms.uTime.value = t;
    // 云内闪电(云闪)：随机照亮云体
    this.icT -= dt;
    let icGlow = 0;
    if (this.phase === 'charge' && this.charge > 0.45 && this.icT <= 0 && Math.random() < dt * 0.6) {
      this.icT = 0.35;
      this.icPos = new THREE.Vector3(rand(-8, 8), rand(22, 34), rand(-5, 5));
    }
    if (this.icT > 0) icGlow = (Math.sin(this.icT * 70) > 0 ? 1 : 0.4) * this.icT * 2.2;

    // graupel / ice motion + collisions
    let collisions = 0;
    const gd = this.gd;
    for (let i = 0; i < gd.length; i++) {
      const p = gd[i];
      p.y += p.vy * dt;
      p.x += Math.sin(t * 1.1 + p.seed) * dt * 0.9;
      if (p.y < 16.5) p.y = 36;
      if (p.y > 36.5) p.y = 17;
      if (Math.abs(p.x) > 8) p.x *= 0.98;
    }
    if ((this._frame = (this._frame || 0) + 1) % 2 === 0) {
      for (let i = 0; i < GRAUPEL_N; i++) {
        const g = gd[i];
        for (let j = GRAUPEL_N; j < gd.length; j++) {
          const c = gd[j];
          const dx = g.x - c.x, dy = g.y - c.y, dz = g.z - c.z;
          if (dx * dx + dy * dy + dz * dz < 0.5) {
            collisions++;
            this._spawnSpark(g.x, g.y, g.z);
            c.y = 17 + Math.random(); // crystal re-enters from below
            break;
          }
        }
      }
    }
    for (let i = 0; i < gd.length; i++) {
      const p = gd[i];
      if (p.ice) {
        this.grains.set(i, p.x, p.y, p.z, 0.5, 0.85, 0.95, 1.0, 0.5);
      } else {
        this.grains.set(i, p.x, p.y, p.z, 0.85, 0.65, 0.75, 1.0, 0.6);
      }
    }
    this.grains.commit();

    // sparks decay
    for (let i = 0; i < this.sd.length; i++) {
      const sp = this.sd[i];
      if (sp.life > 0) sp.life -= dt;
      const a = Math.max(0, sp.life / 0.25);
      this.sparks.set(i, sp.x || 0, sp.y || -10, sp.z || 0, 0.9 + (1 - a) * 0.8, 1.0, 0.95, 0.7, a * 0.9);
    }
    this.sparks.commit();

    // charge build-up
    if (this.phase === 'charge') {
      this.charge = Math.min(1, this.charge + dt * 0.05 + collisions * 0.006);
      if (this.charge >= 1) {
        this._genBolt();
        this.phase = 'leader';
        this.pt = 0;
      }
    }

    // glyph visibility follows charge
    const q = this.charge;
    const setGlyphs = (pc, arr, color, groundQ) => {
      for (let i = 0; i < GLYPH_N; i++) {
        const vis = clamp01(((groundQ ?? q) * GLYPH_N - i) * 0.9);
        const p = arr[i];
        const bob = Math.sin(t * 1.5 + i) * 0.25;
        pc.set(i, p.x, p.y + bob, p.z, 1.15, color[0], color[1], color[2], vis * 0.6);
      }
      pc.commit();
    };
    setGlyphs(this.plus, this.glyphPos.plus, [1.0, 0.72, 0.35]);
    setGlyphs(this.minus, this.glyphPos.minus, [0.45, 0.85, 1.0]);
    setGlyphs(this.gplus, this.glyphPos.gplus, [1.0, 0.85, 0.5], q * 0.9);

    // ---- discharge phases ----
    this.flash = 0;
    if (this.phase === 'charge' || this.phase === 'leader') {
      const g = this.cloud.uniforms;
      if (icGlow > 0) { g.uGlowPos.value.copy(this.icPos); g.uGlowRad.value = 9; }
      g.uGlow.value = icGlow * 3 + (this.phase === 'leader' ? 0.4 : 0);
    } else if (this.phase === 'fade') {
      this.cloud.uniforms.uGlow.value *= 0.85;
    }
    // 电场记录
    this._eT = (this._eT || 0) + dt;
    if (this._eT > 0.1) {
      this._eT = 0;
      this.efield.push(this.phase === 'charge' ? this.charge : this.phase === 'leader' ? 1 : 0.1);
      if (this.efield.length > 240) this.efield.shift();
    }
    if (this.phase === 'leader') {
      this.pt += dt;
      const f = clamp01(this.pt / 1.1);
      this.geoMain.instanceCount = Math.max(1, Math.floor(f * this.mainSegN));
      this.geoBr.instanceCount = Math.max(0, Math.floor(f * f * this.brSegN));
      this.matCore.opacity = 0.35;
      this.matGlow.opacity = 0.08;
      this.matBr.opacity = 0.25;
      this.matBrGlow.opacity = 0.05;
      this.matCore.color.setHex(0xa8b2ff);
      if (f >= 1) { this.phase = 'return'; this.pt = 0; }
    } else if (this.phase === 'return') {
      this.pt += dt;
      const tt = this.pt;
      // return stroke + 2 restrikes
      const pulse = (t0, amp) => {
        const x = tt - t0;
        return x > 0 ? amp * Math.exp(-x * 14) * (x < 0.02 ? x / 0.02 : 1) : 0;
      };
      const I = pulse(0, 1) + pulse(0.3, 0.75) + pulse(0.55, 0.55);
      this.geoMain.instanceCount = this.mainSegN;
      this.geoBr.instanceCount = this.brSegN;
      this.matCore.color.setHex(0xf4f8ff);
      this.matCore.opacity = Math.min(1, I * 1.3);
      this.matGlow.opacity = 0.14 * I;
      this.matBr.opacity = Math.min(1, I * 1.1);
      this.matBrGlow.opacity = 0.12 * I;
      this.strikeLight.position.set(this.strikePos.x, 6, this.strikePos.z);
      this.strikeLight.intensity = 300 * I;
      this.cloudLight.position.set(this.strikePos.x, 22, this.strikePos.z);
      this.cloudLight.intensity = 250 * I;
      this.hemi.intensity = 0.55 + I * 0.6;
      this.cloud.uniforms.uGlowPos.value.set(this.strikePos.x * 0.4, 19, this.strikePos.z * 0.4);
      this.cloud.uniforms.uGlowRad.value = 11;
      this.cloud.uniforms.uGlow.value = 3.5 * I;
      this.sky.material.uniforms.uFlash.value = 0.13 * I;
      this.flash = 0.4 * I;
      if (tt > 0.9) { this.phase = 'fade'; this.pt = 0; }
    } else if (this.phase === 'fade') {
      this.pt += dt;
      const k = 1 - clamp01(this.pt / 0.4);
      this.matCore.opacity = 0.4 * k;
      this.matGlow.opacity = 0.1 * k;
      this.matBr.opacity = 0.25 * k;
      this.matBrGlow.opacity = 0.05 * k;
      this.strikeLight.intensity *= 0.85;
      this.cloudLight.intensity *= 0.85;
      this.hemi.intensity = 0.55;
      this.sky.material.uniforms.uFlash.value *= 0.85;
      if (this.pt > 0.4) {
        this.phase = 'charge';
        this.charge = 0.12;
        this.boltGroup.visible = false;
        this.sky.material.uniforms.uFlash.value = 0;
      }
    }
  }

  _spawnSpark(x, y, z) {
    for (const sp of this.sd) {
      if (sp.life <= 0) {
        sp.x = x; sp.y = y; sp.z = z; sp.life = 0.25;
        return;
      }
    }
  }

  getStatus() {
    if (this.phase === 'charge') {
      return {
        label: '云内电场强度',
        progress: this.charge,
        text: `≈ ${Math.round(this.charge * 300)} kV/m`,
      };
    }
    if (this.phase === 'leader') {
      return { label: '梯级先导', progress: clamp01(this.pt / 1.1), text: '向下开辟电离通道…' };
    }
    return { label: '回击放电', progress: 1, text: '电流 ~30 kA · 通道 ~30000 ℃' };
  }
}
