import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import {
  makeSky, softTexture, makeArrow, rand, clamp01,
  makeDynLabel, farmlandTexture, makeGround, makeTrees,
} from '../utils.js';
import { VolumeCloud } from '../lib/volume.js';
import { parcelProfile, rh } from '../lib/thermo.js';
import { frame, polyline, fillPoly, label, dot, C } from '../lib/chart.js';

/* 1 单位 = 100 m */
const T0 = 31, TD0 = 18;                       // 受热地面上方气块：温度 / 露点
const ENV_A = 29 - 9.2 * 1.8, ENV_B = ENV_A - 7.6 * (4.4 - 1.8);
const envT = (z) => (z < 1.8 ? 29 - 9.2 * z : z < 4.4 ? ENV_A - 7.6 * (z - 1.8) : ENV_B + 0.8 * (z - 4.4));
const PROF = parcelProfile(T0, TD0, 7.5, 0.02);
const LCL_KM = PROF.lcl;
const LCL = LCL_KM * 10;
const EL_KM = (() => {
  for (const p of PROF.pts) if (p.z > LCL_KM + 0.5 && p.T < envT(p.z)) return p.z;
  return 6;
})();
const parcelAt = (z) => PROF.pts[Math.min(PROF.pts.length - 1, Math.max(0, Math.round(z / 0.02)))];

const VAPOR_N = 520;

const CLOUD_GLSL = /* glsl */ `
  uniform float uLCL, uTop, uDev;
  // 以云底为平面的半椭球"穹顶"：多个穹顶叠加 → 花椰菜状积云
  float dome(vec3 p, vec3 c, vec3 r) {
    vec3 q = p - c;
    q.y = max(q.y, 0.0);
    return sdEllipsoid(q, r);
  }
  float cumulusSD(vec3 p) {
    float H = max(uTop - uLCL, 2.0);
    float e = uDev;
    vec3 b = vec3(0.0, uLCL, 0.0);
    // 风切变：越高越往下风向偏
    p.x -= (p.y - uLCL) * 0.08 * e;
    float d = dome(p, b, vec3(9.0 + 4.0 * e, H * 0.62, 8.0 + 3.0 * e));
    d = smin(d, dome(p, b + vec3(-7.0, 0.0, 3.5), vec3(7.0, H * 0.42, 6.5)), 2.5);
    d = smin(d, dome(p, b + vec3(6.5, 0.0, -4.0), vec3(7.5, H * 0.5, 6.5)), 2.5);
    d = smin(d, dome(p, b + vec3(1.0, H * 0.35, 0.5), vec3(6.5 + 2.0 * e, H * 0.65, 6.0 + 2.0 * e)), 3.0);
    d = smin(d, dome(p, b + vec3(-2.5, H * 0.62, -1.0), vec3(4.5 + 2.0 * e, H * 0.38, 4.5 + 1.5 * e)), 2.5);
    d = smin(d, dome(p, b + vec3(3.5, H * 0.5, 2.5), vec3(4.0 + 1.5 * e, H * 0.36, 4.0)), 2.0);
    return d;
  }
  float humilis(vec3 p, vec3 c, float r) {
    return dome(p, c, vec3(r, r * 0.6, r * 0.85));
  }
  float density(vec3 p) {
    if (p.y < uLCL) return 0.0;
    float sd = cumulusSD(p);
    sd = min(sd, humilis(p, vec3(-30.0, uLCL, -16.0), 5.5));
    sd = min(sd, humilis(p, vec3(27.0, uLCL, -24.0), 4.5));
    sd = min(sd, humilis(p, vec3(33.0, uLCL, 14.0), 3.6));
    sd = min(sd, humilis(p, vec3(-22.0, uLCL, 20.0), 3.2));
    if (sd > 5.0) return 0.0;
    // 翻滚上升的团块：低频 Perlin-Worley 位移 + 高频侵蚀
    vec3 q = p * 0.06 + vec3(uTime * 0.003, -uTime * 0.01, 0.0);
    float n = shapeNoise(q);
    float d = -sd + (n - 0.5) * 6.0;
    if (d <= 0.0) return 0.0;
    float dn = detailNoise(p * 0.16 + vec3(0.0, -uTime * 0.035, uTime * 0.01));
    d = d * 0.7 - dn * 1.3 * (1.0 - saturate(d * 0.25));
    d *= saturate((p.y - uLCL) * 0.9);   // 平坦云底
    return clamp(d, 0.0, 3.0);
  }
`;

export default class CloudScene extends SceneBase {
  static bloom = { strength: 0.3, radius: 0.6, threshold: 0.88 };
  static info = {
    title: '云的形成',
    subtitle: '热对流 · 绝热冷却 · 抬升凝结 · 潜热',
    note: '水汽本身看不见；我们看到的"云"，是每立方米上亿个直径约 0.01 mm 的小水滴对阳光的散射。云底之所以平坦，是因为同一片区域的气块到达饱和的高度(LCL)几乎相同。',
  };
  static chart = { title: '气块法：温度 - 高度廓线', h: 190 };
  static stages = [
    {
      title: '太阳加热地面',
      text: '晴天里城镇、裸土比周围的农田、水面升温更快(比热容小、反照率不同)，贴地空气被加热、密度变小。受热空气聚成"热泡"，像热气球一样开始上浮——这就是热对流。',
      cam: [22, 7, 34], target: [0, 4, 0], dur: 10,
    },
    {
      title: '上升 · 膨胀 · 干绝热冷却',
      text: '越往高处气压越低，上升的气块不断膨胀、对外做功，自身温度下降：未饱和空气每升高 1 km 约降温 9.8 ℃(干绝热递减率)。只要气块比周围空气暖(图中橙线在红线右侧)，它就继续获得浮力上升。',
      cam: [30, 12, 42], target: [0, 9, 0], dur: 12,
    },
    {
      title: '到达抬升凝结高度 (LCL)',
      text: `气块降温而露点下降得慢，二者在约 ${(LCL_KM * 1000).toFixed(0)} m 处相遇——相对湿度达到 100%。水汽以尘埃、海盐等"凝结核"为中心凝结成云滴，这一高度就是平坦的云底。估算：LCL ≈ 125 m ×(气温 − 露点)。`,
      cam: [-30, 17, 38], target: [0, LCL, 0], dur: 12,
    },
    {
      title: '凝结释放潜热 · 湿绝热上升',
      text: '水汽凝结时放出潜热(约 2500 J/g)，抵消了一部分膨胀冷却：饱和气块只以约 5–6 ℃/km 降温(湿绝热)。气块因此比环境更暖、浮力更大，向上加速——图中橙色阴影面积就是对流有效位能 (CAPE)。',
      cam: [36, 30, 56], target: [0, 28, 0], dur: 13,
    },
    {
      title: '积云发展 · 平衡高度封顶',
      text: `上升气流源源不断输送水汽，云由扁平的淡积云发展为高耸的浓积云，顶部呈花椰菜状翻滚。当气块温度降到与环境相同(平衡高度，约 ${EL_KM.toFixed(1)} km)，浮力消失，云塔停止增高。若能量更强，将发展成积雨云。`,
      cam: [58, 34, 86], target: [0, 30, 0], dur: 14,
    },
  ];

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 50;
    this.camera.position.set(58, 34, 86);
    this.targetPos.set(0, 26, 0);
    this.controlCfg = { minDistance: 12, maxDistance: 220, maxPolarAngle: Math.PI * 0.5 };

    s.add(makeSky(0x2a62b8, 0xd4e7f7, { exponent: 0.8 }));
    s.fog = new THREE.Fog(0xc6ddf0, 160, 520);

    s.add(new THREE.HemisphereLight(0xbcd8ff, 0x5d6b4a, 0.9));
    const sunPos = new THREE.Vector3(70, 60, -45);
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.0);
    sun.position.copy(sunPos);
    s.add(sun);
    this.sunDir = sunPos.clone().normalize();
    const sunSpr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: softTexture(), color: 0xfff2c8, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }));
    sunSpr.position.copy(this.sunDir).multiplyScalar(420);
    sunSpr.scale.setScalar(110);
    s.add(sunSpr);

    // ---- ground: 农田 + 中央城镇(受热区) ----
    const ground = makeGround({
      radius: 260, flat: 110, hill: 18,
      texture: farmlandTexture({ world: 520, center: { x: 0, z: 0, r: 10 } }),
    });
    s.add(ground);
    const trees = makeTrees(700, { radius: 105, avoid: 13 });
    trees.scale.setScalar(1);
    s.add(trees);

    // heat haze dome over town
    this.hotMat = new THREE.MeshBasicMaterial({
      color: 0xffa860, transparent: true, opacity: 0.12, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    const hot = new THREE.Mesh(new THREE.CircleGeometry(10, 48), this.hotMat);
    hot.rotation.x = -Math.PI / 2;
    hot.position.y = 0.08;
    s.add(hot);

    // ---- 高度标尺 ----
    this._buildRuler(-44, -30);

    // ---- LCL plane ----
    this.lclMat = new THREE.MeshBasicMaterial({
      color: 0xdfeeff, transparent: true, opacity: 0.08, side: THREE.DoubleSide, depthWrite: false,
    });
    const lclPlane = new THREE.Mesh(new THREE.RingGeometry(0, 40, 64), this.lclMat);
    lclPlane.rotation.x = -Math.PI / 2;
    lclPlane.position.y = LCL;
    s.add(lclPlane);
    const ringEdge = new THREE.Mesh(
      new THREE.RingGeometry(39.6, 40, 96),
      new THREE.MeshBasicMaterial({ color: 0xe8f3ff, transparent: true, opacity: 0.35, side: THREE.DoubleSide }),
    );
    ringEdge.rotation.x = -Math.PI / 2;
    ringEdge.position.y = LCL;
    s.add(ringEdge);

    // ---- volumetric cumulus ----
    this.cloud = new VolumeCloud({
      min: [-44, LCL - 0.3, -38], max: [44, EL_KM * 10 + 4, 34],
      head: '', density: CLOUD_GLSL,
      uniforms: {
        uLCL: { value: LCL }, uTop: { value: LCL + 3 }, uDev: { value: 0.1 },
      },
      sunDir: this.sunDir.toArray(), sunIntensity: 1.6,
      ambTop: 0x9fb9da, ambBottom: 0x3e4a5a,
      sigma: 1.1, lightStep: 0.8, steps: 72, lightSteps: 6, minStep: 0.35,
    });
    s.add(this.cloud.mesh);

    // ---- updraft arrows ----
    this.arrows = [];
    for (let i = 0; i < 7; i++) {
      const a = makeArrow(0xffc890, 2.6);
      a.userData.phase = i / 7;
      a.userData.ang = rand(0, Math.PI * 2);
      a.userData.rad = rand(1.5, 5);
      s.add(a);
      this.arrows.push(a);
    }

    // shimmer + vapor
    this.shimmer = this.addPoints(90, softTexture(), { blending: THREE.AdditiveBlending });
    this.shimmerData = [];
    for (let i = 0; i < 90; i++) this.shimmerData.push({ x: rand(-9, 9), z: rand(-9, 9), y: rand(0, 5), v: rand(0.8, 1.8) });
    this.vapor = this.addPoints(VAPOR_N, softTexture(), { blending: THREE.AdditiveBlending });
    this.vd = [];
    for (let i = 0; i < VAPOR_N; i++) this.vd.push(this._newVapor(true));

    // ---- tracked air parcel ----
    this.parcelMat = new THREE.ShaderMaterial({
      uniforms: { uCol: { value: new THREE.Color(0xffa860) }, uA: { value: 1 } },
      vertexShader: `varying vec3 vN; varying vec3 vV;
        void main(){ vec4 mv = modelViewMatrix*vec4(position,1.0); vN = normalize(normalMatrix*normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix*mv; }`,
      fragmentShader: `uniform vec3 uCol; uniform float uA; varying vec3 vN; varying vec3 vV;
        void main(){ float f = pow(1.0 - abs(dot(vN, vV)), 2.2); gl_FragColor = vec4(uCol * (0.35 + 1.6*f), (0.12 + 0.75*f) * uA); }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.parcel = new THREE.Mesh(new THREE.SphereGeometry(1.6, 32, 20), this.parcelMat);
    this.parcel.renderOrder = 40;
    s.add(this.parcel);
    this.parcelLabel = makeDynLabel({ worldH: 3.2, width: 380, lines: 2, fontSize: 26 });
    s.add(this.parcelLabel);
    this.pz = 0;        // 气块高度 (单位)

    this.dev = 0.1;
    this.top = LCL + 3;

    this.addLabel('城镇/裸土升温快 → 热泡', 14, 3.2, 10, { worldH: 2.2, stages: [0, 1] });
    this.addLabel('干绝热冷却 9.8 ℃/km', 9, 9, 4, { worldH: 2.2, stages: [1] });
    this.addLabel(`抬升凝结高度 LCL ≈ ${(LCL_KM * 1000).toFixed(0)} m · 平坦云底`, -26, LCL + 1.2, 16, { worldH: 2.4, stages: [2, 3, 4] });
    this.addLabel('凝结放出潜热 → 浮力增强', 16, 30, 6, { worldH: 2.6, stages: [3] });
    this.addLabel('淡积云', -30, LCL + 7, -16, { worldH: 2.4, stages: [4] });
    this.addLabel('浓积云 · 花椰菜状云顶', 20, EL_KM * 10 - 2, 4, { worldH: 3, stages: [4] });
  }

  _buildRuler(x, z) {
    const g = new THREE.Group();
    const mat = new THREE.LineBasicMaterial({ color: 0xe6f0ff, transparent: true, opacity: 0.55 });
    const pts = [new THREE.Vector3(x, 0, z), new THREE.Vector3(x, 60, z)];
    for (let k = 0; k <= 6; k++) {
      pts.push(new THREE.Vector3(x, k * 10, z), new THREE.Vector3(x + 1.6, k * 10, z));
    }
    const geo = new THREE.BufferGeometry().setFromPoints(pts);
    g.add(new THREE.LineSegments(geo, mat));
    this.scene.add(g);
    for (let k = 1; k <= 6; k++) {
      const env = envT(k).toFixed(0);
      this.addLabel(`${k} km · ${env}℃`, x - 4.5, k * 10, z, { worldH: 1.7, fontSize: 28, bg: 'rgba(10,16,30,0.45)' });
    }
  }

  _newVapor(scatter = false) {
    const a = rand(0, Math.PI * 2), r = Math.pow(Math.random(), 0.5) * 8;
    return {
      x: Math.cos(a) * r, z: Math.sin(a) * r,
      y: scatter ? rand(0.3, LCL) : rand(0.3, 1.5),
      v: rand(1.9, 3.2), seed: rand(0, 10),
    };
  }

  reset() {
    this.t = 0;
    this.dev = 0.1;
    this.pz = 0;
    for (let i = 0; i < VAPOR_N; i++) this.vd[i] = this._newVapor(true);
  }

  onStage(i) {
    // 让追踪气块从与步骤匹配的高度开始
    const starts = [0, 2, LCL - 3, LCL + 2, LCL + 6];
    this.pz = starts[i] ?? 0;
    if (i >= 3) this.dev = Math.max(this.dev, i === 4 ? 0.55 : 0.35);
  }

  update(dt) {
    super.update(dt);
    const t = this.t;

    // 云的发展：浮力持续，缓慢发展到平衡高度
    this.dev = Math.min(1, this.dev + dt * 0.012);
    const e = 1 - Math.pow(1 - this.dev, 2);
    this.top = LCL + 2.5 + (EL_KM * 10 - LCL - 2.5) * e;
    const u = this.cloud.uniforms;
    u.uTime.value = t;
    u.uDev.value = e;
    u.uTop.value = this.top;

    this.hotMat.opacity = 0.1 + 0.05 * Math.sin(t * 1.3);
    this.lclMat.opacity = this.stage === 2 ? 0.16 + 0.06 * Math.sin(t * 3) : 0.06;

    for (const a of this.arrows) {
      const cyc = (t * 0.1 + a.userData.phase) % 1;
      const yTop = this.top - 4;
      a.position.set(
        Math.cos(a.userData.ang + cyc * 2) * a.userData.rad,
        1 + cyc * yTop,
        Math.sin(a.userData.ang + cyc * 2) * a.userData.rad,
      );
      a.userData.mat.opacity = 0.45 * Math.sin(cyc * Math.PI) * (a.position.y > LCL ? 0.5 : 1);
    }

    for (let i = 0; i < 90; i++) {
      const p = this.shimmerData[i];
      p.y += p.v * dt;
      if (p.y > 5) { p.y = 0.1; p.x = rand(-9, 9); p.z = rand(-9, 9); }
      this.shimmer.set(i, p.x + Math.sin(t * 3 + i) * 0.2, p.y, p.z,
        0.9, 1.0, 0.72, 0.42, 0.1 * Math.sin((p.y / 5) * Math.PI));
    }
    this.shimmer.commit();

    // 不可见的水汽(示意)：随上升气流汇聚，到 LCL 消失在云里
    for (let i = 0; i < VAPOR_N; i++) {
      const p = this.vd[i];
      p.y += p.v * dt;
      p.x += Math.sin(t * 0.8 + p.seed) * dt * 0.6;
      p.z += Math.cos(t * 0.7 + p.seed * 1.3) * dt * 0.6;
      p.x *= 1 - 0.035 * dt; p.z *= 1 - 0.035 * dt;
      if (p.y > LCL + 1.2) this.vd[i] = this._newVapor();
      const near = clamp01((p.y - 4) / (LCL - 4));
      const fadeTop = clamp01((LCL + 1.2 - p.y) / 1.5);
      this.vapor.set(i, p.x, p.y, p.z, 0.5 + near * 0.6, 0.72, 0.85, 1.0, (0.04 + near * 0.18) * fadeTop);
    }
    this.vapor.commit();

    // ---- tracked parcel ----
    const zkm = this.pz / 10;
    const pp = parcelAt(zkm);
    const buoy = pp.T - envT(zkm);
    const w = 1.1 + Math.max(0, buoy) * 0.18;
    this.pz += w * dt;
    const topZ = this.top - 1;
    let alpha = 1;
    if (this.pz > topZ) {
      alpha = clamp01(1 - (this.pz - topZ) / 3);
      if (this.pz > topZ + 3) this.pz = 0;
    }
    alpha *= clamp01(this.pz / 1.5 + 0.2);
    const sway = Math.sin(t * 0.5) * 0.8;
    this.parcel.position.set(sway + (this.pz / 10) * 1.2, this.pz + 1.4, 1.5);
    const expand = Math.pow(1013 / (1013 * Math.exp(-zkm / 8)), 1 / 3);
    this.parcel.scale.setScalar(1 + (expand - 1) * 3);
    const col = this.parcelMat.uniforms.uCol.value;
    if (pp.sat) col.setRGB(0.85, 0.95, 1.0); else col.setRGB(1.0, 0.55 + 0.35 * zkm / LCL_KM, 0.3 + 0.5 * zkm / LCL_KM);
    this.parcelMat.uniforms.uA.value = alpha;
    this.parcelLabel.position.set(this.parcel.position.x + 7.5, this.parcel.position.y + 1.2, this.parcel.position.z);
    this.parcelLabel.visible = this.labelsOn && alpha > 0.2;
    this.parcelLabel.material.opacity = alpha;
    const hum = rh(pp.T, pp.Td);
    this.parcelLabel.userData.set(
      `气块 ${pp.T.toFixed(1)}℃ · 环境 ${envT(zkm).toFixed(1)}℃\n${pp.sat ? '已饱和 · 凝结成云' : `湿度 ${hum.toFixed(0)}%`} · ${buoy >= 0 ? '浮力↑' : '负浮力↓'}`,
      pp.sat ? '#dff1ff' : '#ffd9b0',
    );
    this.pInfo = { zkm, T: pp.T };
  }

  drawChart(ctx, w, h) {
    const f = frame(ctx, w, h, {
      x: [-15, 35], y: [0, 7],
      xTicks: [-10, 0, 10, 20, 30], yTicks: [0, 1, 2, 3, 4, 5, 6, 7],
      xFmt: (v) => `${v}℃`, yFmt: (v) => `${v}km`, pad: { l: 34, b: 18 },
    });
    const { X, Y } = f;
    // CAPE shading
    const cape = [];
    for (const p of PROF.pts) if (p.sat && p.z <= EL_KM) cape.push([X(p.T), Y(p.z)]);
    for (let i = PROF.pts.length - 1; i >= 0; i--) {
      const p = PROF.pts[i];
      if (p.sat && p.z <= EL_KM) cape.push([X(envT(p.z)), Y(p.z)]);
    }
    fillPoly(ctx, cape, 'rgba(255,170,80,0.22)');
    // environment
    const env = [];
    for (let z = 0; z <= 7; z += 0.1) env.push([X(envT(z)), Y(z)]);
    polyline(ctx, env, C.red, 2);
    // parcel dry / moist
    const dry = [], moist = [], td = [];
    for (const p of PROF.pts) {
      (p.sat ? moist : dry).push([X(p.T), Y(p.z)]);
      if (!p.sat) td.push([X(p.Td), Y(p.z)]);
    }
    moist.unshift(dry[dry.length - 1]);
    polyline(ctx, dry, C.orange, 2);
    polyline(ctx, moist, C.cyan, 2);
    polyline(ctx, td, C.green, 1.6, [4, 3]);
    // LCL, EL
    polyline(ctx, [[f.x0, Y(LCL_KM)], [f.x1, Y(LCL_KM)]], 'rgba(230,240,255,0.5)', 1, [2, 3]);
    label(ctx, 'LCL 云底', f.x1 - 2, Y(LCL_KM) - 7, C.white, 'right');
    polyline(ctx, [[f.x0, Y(EL_KM)], [f.x1, Y(EL_KM)]], 'rgba(230,240,255,0.35)', 1, [2, 3]);
    label(ctx, '平衡高度 云顶', f.x1 - 2, Y(EL_KM) - 7, C.white, 'right');
    // legend
    const lx = f.x0 + 6, ly = f.y0 - 52;
    label(ctx, '— 环境气温', lx, ly, C.red);
    label(ctx, '— 气块(干绝热)', lx, ly + 13, C.orange);
    label(ctx, '— 气块(湿绝热)', lx, ly + 26, C.cyan);
    label(ctx, '┅ 气块露点', lx, ly + 39, C.green);
    label(ctx, 'CAPE', X(6), Y(3.9), '#ffc680', 'center');
    if (this.pInfo) dot(ctx, X(this.pInfo.T), Y(this.pInfo.zkm), 4, '#fff', 10);
  }

  getStatus() {
    return {
      label: '积云发展度',
      progress: this.dev,
      text: `云顶 ${(this.top / 10).toFixed(1)} km · 云底 ${(LCL_KM).toFixed(2)} km`,
    };
  }
}
