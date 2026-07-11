import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, puffTexture, rand, clamp01 } from '../utils.js';

const BAND_N = 1800;   // 螺旋雨带
const WALL_N = 620;    // 眼墙
const OUT_N = 700;     // 高空外流云盖
const EYE_N = 50;      // 眼内下沉气流
const FOAM_N = 260;    // 海面白浪
const TRACER_N = 14;   // 次级环流示踪

const RM = 11;         // 最大风速半径(眼墙)

export default class TyphoonScene extends SceneBase {
  static bloom = { strength: 0.4, radius: 0.7, threshold: 0.8 };
  static info = {
    title: '台风',
    subtitle: '热带气旋 · 大气热机',
    steps: [
      '海温 ≥26.5 ℃ 的暖洋面持续蒸发，向大气输送水汽——潜热是台风的能量来源',
      '低压中心吸入四周空气，科里奥利力使气流在北半球逆时针旋入，卷出螺旋雨带',
      '空气在眼墙处剧烈上升、凝结释放潜热——这里风雨最强',
      '角动量守恒：空气越靠近中心转得越快，最大风速出现在眼墙',
      '气流到达高空后顺时针辐散流出(外流云盖)；中心气流下沉增温，形成晴朗平静的台风眼',
    ],
    note: '亮色光点演示"次级环流"：暖湿空气沿海面旋入(橙) → 眼墙内爆发上升(白) → 高空外流(蓝)。一个成熟台风每天释放的能量相当于数百倍全球发电量。',
  };

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 50;
    this.camera.position.set(34, 96, 66);
    this.targetPos.set(0, 4, 0);
    this.controlCfg = { minDistance: 30, maxDistance: 220, maxPolarAngle: Math.PI * 0.49 };

    s.add(makeSky(0x6d89ad, 0xc2cfdd));
    s.fog = new THREE.Fog(0xaebccb, 220, 520);
    s.add(new THREE.HemisphereLight(0xd8e4f2, 0x2a4258, 1.0));
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.1);
    sun.position.set(80, 90, 40);
    s.add(sun);

    // ---- ocean ----
    this.oceanMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uTheta: { value: 0 },
        uWind: { value: 0.3 },
      },
      vertexShader: `
        varying vec2 vXZ;
        void main() {
          vXZ = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        uniform float uTime, uTheta, uWind;
        varying vec2 vXZ;
        void main() {
          vec2 p = vXZ;
          float r = length(p);
          float aa = atan(p.y, p.x);
          vec3 deep = vec3(0.008, 0.055, 0.10);
          vec3 lite = vec3(0.025, 0.13, 0.20);
          float n = 0.5
                  + 0.10 * sin(p.x * 0.045 + p.y * 0.03 + uTime * 0.5)
                  + 0.08 * sin(p.x * 0.021 - p.y * 0.055 - uTime * 0.33)
                  + 0.05 * sin(r * 0.06 - uTime * 0.4);
          vec3 col = mix(deep, lite, n);
          // wind-driven spiral foam streaks near the core
          float streak = sin(aa * 9.0 + r * 0.45 - uTheta * 6.0);
          float amp = exp(-pow((r - 15.0) / 22.0, 2.0)) * uWind;
          col += vec3(0.55, 0.62, 0.68) * max(streak, 0.0) * amp * 0.2;
          // cloud shadow
          col *= 1.0 - 0.4 * exp(-r * r / 4200.0);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const ocean = new THREE.Mesh(new THREE.PlaneGeometry(900, 900), this.oceanMat);
    ocean.rotation.x = -Math.PI / 2;
    s.add(ocean);

    const puffTex = puffTexture();

    // ---- spiral rainbands: particles flow inward along log-spiral arms ----
    this.bands = this.addPoints(BAND_N, puffTex);
    this.bd = [];
    const ARMS = 4;
    for (let i = 0; i < BAND_N; i++) {
      this.bd.push({
        arm: i % ARMS,
        s: Math.random() * 6.0,
        jT: (Math.random() + Math.random() - 1) * 0.17,
        jR: (Math.random() + Math.random() + Math.random() - 1.5) * 2.4,
        jH: rand(-1.4, 1.4),
        size: rand(2.9, 5.2),
        rot: rand(0, Math.PI * 2),
        aj: rand(0.75, 1.15),
      });
    }

    // ---- eyewall (stadium effect: radius grows with height) ----
    this.wall = this.addPoints(WALL_N, puffTex);
    this.wd = [];
    for (let i = 0; i < WALL_N; i++) {
      this.wd.push({
        phi: rand(0, Math.PI * 2),
        h: Math.pow(Math.random(), 0.8) * 28 + 2,
        jR: rand(-1.1, 1.1),
        size: rand(2.6, 4.4),
        rot: rand(0, Math.PI * 2),
      });
    }

    // ---- upper-level outflow (cirrus shield) ----
    this.outflow = this.addPoints(OUT_N, puffTex);
    this.od = [];
    for (let i = 0; i < OUT_N; i++) this.od.push(this._newOutflow(true));

    // ---- eye subsidence wisps ----
    this.eye = this.addPoints(EYE_N, softTexture(), { blending: THREE.AdditiveBlending });
    this.ed = [];
    for (let i = 0; i < EYE_N; i++) {
      this.ed.push({ a: rand(0, Math.PI * 2), r: rand(1, 6.5), h: rand(6, 26), v: rand(0.8, 1.6) });
    }

    // ---- sea foam whitecaps under eyewall ----
    this.foam = this.addPoints(FOAM_N, softTexture(), { blending: THREE.AdditiveBlending });
    this.fd = [];
    for (let i = 0; i < FOAM_N; i++) {
      this.fd.push({ phi: rand(0, Math.PI * 2), r: rand(9, 24), sp: rand(0.7, 1.3) });
    }

    // ---- secondary circulation tracers ----
    this.tracers = this.addPoints(TRACER_N, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.tracers.points.renderOrder = 30;
    this.td = [];
    for (let i = 0; i < TRACER_N; i++) {
      this.td.push({ phase: Math.floor(Math.random() * 3), p: Math.random(), th: rand(0, Math.PI * 2) });
    }

    this.Theta = 0;   // 整体旋转相位
    this.vmax = 18;   // m/s

    this.addLabel('台风眼 · 下沉增温 · 晴朗', 0, 40, 0, { worldH: 4.6 });
    this.addLabel('眼墙 —— 风雨最强', 26, 33, -10, { worldH: 4.2 });
    this.addLabel('螺旋雨带', 56, 16, -38, { worldH: 4.2 });
    this.addLabel('高空外流云盖 (辐散)', -52, 37, 30, { worldH: 4.2 });
    this.addLabel('暖洋面 ≥26.5 ℃ · 潜热供能', 66, 5, 46, { worldH: 4.2 });
  }

  _newOutflow(scatter) {
    const th = rand(0, Math.PI * 2);
    const r = scatter ? rand(15, 70) : rand(14, 19);
    return {
      th, r,
      L: rand(0.7, 1.1) * 14 * 4,   // 角动量 ~ ω0·r0²
      size: rand(4.5, 7.5),
      rot: rand(0, Math.PI * 2),
      aj: rand(0.6, 1),
    };
  }

  reset() {
    this.t = 0;
    this.vmax = 18;
    this.Theta = 0;
  }

  update(dt) {
    super.update(dt);
    const t = this.t;

    // intensification: 18 → ~55 m/s
    this.vmax = 18 + 37 * (1 - Math.exp(-t / 28)) + 2.5 * Math.sin(t * 0.12);
    const wind = this.vmax / 55;

    this.Theta += dt * 0.16 * wind;
    const TH = this.Theta;

    this.oceanMat.uniforms.uTime.value = t;
    this.oceanMat.uniforms.uTheta.value = TH;
    this.oceanMat.uniforms.uWind.value = wind;

    const cLow = new THREE.Color(0x8296aa);
    const cHigh = new THREE.Color(0xffffff);
    const tmpC = new THREE.Color();

    // ---- rainbands: flow along inward log-spirals (pattern stays steady) ----
    for (let i = 0; i < BAND_N; i++) {
      const p = this.bd[i];
      p.s += dt * 0.11 * (0.5 + wind);
      if (p.s > 6) p.s -= 6;
      const r = RM + 1 + 78 * Math.exp(-0.52 * p.s) + p.jR;
      const th = p.arm * (Math.PI / 2) + 1.85 * p.s + p.jT + TH;
      const h = 5 + (86 - r) * 0.075 + p.jH;
      const x = r * Math.cos(th), z = -r * Math.sin(th);
      const hf = clamp01(h / 14);
      tmpC.copy(cLow).lerp(cHigh, hf);
      const edgeFade = clamp01((90 - r) / 12) * clamp01((r - RM - 0.5) / 3);
      this.bands.set(i, x, h, z, p.size, tmpC.r, tmpC.g, tmpC.b, 0.5 * p.aj * edgeFade, p.rot);
    }
    this.bands.commit();

    // ---- eyewall ----
    for (let i = 0; i < WALL_N; i++) {
      const p = this.wd[i];
      const r = RM + p.h * 0.17 + p.jR;   // stadium effect
      p.phi += (this.vmax / r) * 0.05 * dt * 8;
      const x = r * Math.cos(p.phi), z = -r * Math.sin(p.phi);
      const hf = clamp01(p.h / 30);
      tmpC.copy(cLow).lerp(cHigh, hf * hf * 0.3 + hf * 0.7);
      this.wall.set(i, x, p.h, z, p.size, tmpC.r, tmpC.g, tmpC.b, 0.72, p.rot);
    }
    this.wall.commit();

    // ---- outflow: L conserved → spin slows as r grows ----
    for (let i = 0; i < OUT_N; i++) {
      const p = this.od[i];
      p.r += dt * (1.5 + wind);
      p.th += (p.L / (p.r * p.r)) * dt * 2.2;
      if (p.r > 72) this.od[i] = this._newOutflow(false);
      const h = 30 + 1.5 * Math.exp(-p.r / 40);
      const x = p.r * Math.cos(p.th), z = -p.r * Math.sin(p.th);
      const a = 0.3 * p.aj * clamp01((70 - p.r) / 15) * clamp01((p.r - 15.5) / 5);
      this.outflow.set(i, x, h, z, p.size, 0.96, 0.98, 1.0, a, p.rot);
    }
    this.outflow.commit();

    // ---- eye wisps (subsidence) ----
    for (let i = 0; i < EYE_N; i++) {
      const p = this.ed[i];
      p.h -= p.v * dt;
      p.a += dt * 0.3;
      if (p.h < 5) { p.h = 26; p.r = rand(1, 6.5); }
      this.eye.set(i, p.r * Math.cos(p.a), p.h, -p.r * Math.sin(p.a),
        2.2, 1.0, 1.0, 1.0, 0.05);
    }
    this.eye.commit();

    // ---- foam ----
    for (let i = 0; i < FOAM_N; i++) {
      const p = this.fd[i];
      p.phi += (this.vmax / p.r) * 0.045 * dt * 8 * p.sp;
      const x = p.r * Math.cos(p.phi), z = -p.r * Math.sin(p.phi);
      const a = 0.22 * wind * clamp01((26 - p.r) / 8);
      this.foam.set(i, x, 0.5, z, rand(0.7, 1.0), 0.9, 0.95, 1.0, a);
    }
    this.foam.commit();

    // ---- secondary circulation tracers ----
    const cIn = { r: 1.0, g: 0.66, b: 0.4 };   // 暖湿入流
    const cUp = { r: 1.0, g: 1.0, b: 1.0 };    // 上升
    const cOut = { r: 0.6, g: 0.85, b: 1.0 };  // 外流
    for (let i = 0; i < TRACER_N; i++) {
      const p = this.td[i];
      let x, y, z, cr, cg, cb;
      if (p.phase === 0) {          // 沿海面旋入
        p.p += dt * 0.14 * (0.5 + wind);
        const r = 62 - 50 * p.p;
        p.th += (this.vmax / r) * 0.05 * dt * 8;
        x = r * Math.cos(p.th); z = -r * Math.sin(p.th); y = 2.2;
        cr = cIn.r; cg = cIn.g; cb = cIn.b;
        if (p.p >= 1) { p.phase = 1; p.p = 0; }
      } else if (p.phase === 1) {   // 眼墙内上升
        p.p += dt * 0.5;
        y = 2.2 + 27 * p.p;
        const r = RM + y * 0.17;
        p.th += (this.vmax / r) * 0.05 * dt * 8;
        x = r * Math.cos(p.th); z = -r * Math.sin(p.th);
        const k = p.p;
        cr = cIn.r + (cUp.r - cIn.r) * k; cg = cIn.g + (cUp.g - cIn.g) * k; cb = cIn.b + (cUp.b - cIn.b) * k;
        if (p.p >= 1) { p.phase = 2; p.p = 0; }
      } else {                      // 高空外流
        p.p += dt * 0.3;
        const r = 16 + 46 * p.p;
        p.th += (14 * 16 / (r * r)) * dt * 2.2;
        x = r * Math.cos(p.th); z = -r * Math.sin(p.th); y = 30.5;
        cr = cOut.r; cg = cOut.g; cb = cOut.b;
        if (p.p >= 1) { p.phase = 0; p.p = 0; p.th = rand(0, Math.PI * 2); }
      }
      const fadeEnd = p.p > 0.9 ? (1 - p.p) * 10 : 1;
      this.tracers.set(i, x, y, z, 1.7, cr, cg, cb, 0.95 * fadeEnd);
    }
    this.tracers.commit();
  }

  getStatus() {
    const v = this.vmax;
    let grade = '热带风暴';
    if (v >= 51) grade = '超强台风';
    else if (v >= 41.5) grade = '强台风';
    else if (v >= 32.7) grade = '台风';
    else if (v >= 24.5) grade = '强热带风暴';
    const pres = Math.round(1010 - (v / 6.7) ** 2);
    return {
      label: '最大风速',
      progress: clamp01(v / 60),
      text: `${v.toFixed(0)} m/s · ${pres} hPa · ${grade}`,
    };
  }
}
