import * as THREE from 'three';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, puffTexture, glyphTexture, rand, clamp01 } from '../utils.js';

const GRAUPEL_N = 90;   // 霰粒(下沉、带负电)
const ICE_N = 140;      // 冰晶(上升、带正电)
const GLYPH_N = 26;

export default class LightningScene extends SceneBase {
  static bloom = { strength: 0.65, radius: 0.5, threshold: 0.85 };
  static info = {
    title: '雷电的形成',
    subtitle: '起电 · 电荷分离 · 击穿放电',
    steps: [
      '积雨云内强烈的升降气流让上升的冰晶与下沉的霰粒不断碰撞，摩擦转移电荷',
      '轻的冰晶带正电被抬向云顶，重的霰粒带负电沉向云底——电荷分离形成"云内电池"',
      '云底负电荷在地面感应出正电荷，云地间电场可达数十万 V/m',
      '空气被击穿：梯级先导以约 50 m 一跳向下开辟电离通道',
      '先导接地瞬间，回击电流(可达数万安培)沿通道冲上，通道温度骤升至 ~30000 ℃，空气爆炸式膨胀发出雷声',
    ],
    note: '一次闪电常包含多次回击，这就是闪电"频闪"的原因。演示中先导速度被大幅放慢以便观察。',
  };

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

    // ---- cumulonimbus: column + anvil ----
    const PUFF_N = 400;
    this.puffs = this.addPoints(PUFF_N, puffTexture());
    const cBot = new THREE.Color(0x232c3a), cMid = new THREE.Color(0x46586e), cTop = new THREE.Color(0xa9bacc);
    this.pd = [];
    for (let i = 0; i < PUFF_N; i++) {
      let x, y, z, size;
      if (i < 270) { // column, 15..38
        y = 15 + Math.pow(Math.random(), 0.9) * 23;
        const rr = Math.pow(Math.random(), 0.5) * (9.5 - (y - 15) * 0.06);
        const a = rand(0, Math.PI * 2);
        x = Math.cos(a) * rr; z = Math.sin(a) * rr * 0.85;
        size = rand(3, 6);
      } else { // anvil, 37..43
        y = 37 + Math.random() * 6;
        const rr = Math.pow(Math.random(), 0.55) * 24;
        const a = rand(0, Math.PI * 2);
        x = Math.cos(a) * rr; z = Math.sin(a) * rr * 0.7;
        size = rand(4.5, 8);
      }
      const f = clamp01((y - 15) / 28);
      const col = f < 0.5 ? cBot.clone().lerp(cMid, f * 2) : cMid.clone().lerp(cTop, (f - 0.5) * 2);
      this.pd.push({ x, y, z, size, col, rot: rand(0, Math.PI * 2), phase: rand(0, Math.PI * 2) });
    }
    this.pd.sort((a, b) => a.y - b.y);
    for (let i = 0; i < PUFF_N; i++) {
      const p = this.pd[i];
      this.puffs.set(i, p.x, p.y, p.z, p.size, p.col.r, p.col.g, p.col.b, 0.6, p.rot);
    }
    this.puffs.commit();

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

    this.addLabel('冰晶↑ 与 霰粒↓ 碰撞起电', 15, 27, 8, { worldH: 2.4 });
    this.addLabel('正电荷区 (云顶)', -17, 39, 6, { worldH: 2.4 });
    this.addLabel('负电荷区 (云底)', -14, 17, 7, { worldH: 2.4 });
    this.addLabel('地面感应正电荷', 16, 2, 10, { worldH: 2.4 });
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

    // cloud churn
    for (let i = 0; i < this.pd.length; i++) {
      const p = this.pd[i];
      this.puffs.pos[i * 3] = p.x + Math.sin(t * 0.25 + p.phase) * 0.4;
      this.puffs.pos[i * 3 + 1] = p.y + Math.sin(t * 0.35 + p.phase) * 0.3;
    }
    this.puffs.geo.attributes.position.needsUpdate = true;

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
