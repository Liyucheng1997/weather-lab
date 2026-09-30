import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, rand, clamp01, makeDynLabel } from '../utils.js';
import { frame, polyline, label, C } from '../lib/chart.js';

/*
 * 地震：弹性回跳 + 地震波
 * 1 单位 = 1 km，地块 80 km × 24 km × 30 km，前表面 z = 0 为剖面
 * 波速采用真实值 (km/s)，演示时间 × 0.6 放慢
 */
const W = 40, DEPTH = 30, ZB = -24;
const VP = 6.0, VS = 3.5, VR = 3.0;
const HYPO_DEPTH = 12;
const SLIP_VIS = 2.2;         // 可视化滑移量(夸大)
const LOCK_W = 5.0;           // 闭锁宽度
const SLOW = 0.6;
const ROAD_Z = -9;
const COLLAPSE = 0.5;       // 房屋倒塌的晃动阈值(演示单位)
const STATION = new THREE.Vector3(30, 0, -5);

const FAULTS = {
  thrust: { name: '逆断层', dip: 40, desc: '挤压：上盘沿断层面向上逆冲' },
  normal: { name: '正断层', dip: 60, desc: '拉张：上盘沿断层面向下滑落' },
  strike: { name: '走滑断层', dip: 90, desc: '剪切：两盘水平错动' },
};

// 时间线 (τ = 破裂后的演示秒数)
const T_LOAD = 12;            // 应力积累时长
const STAGE_TAU = [null, 0, 2.2, 9, 14, 24];
const TAU_END = 36;

/* ---------- 地表起伏(两侧连续) ---------- */
const relief = (x, z) => 0.7 + 0.45 * Math.sin(x * 0.13 + 0.6) * Math.cos(z * 0.19) + 0.25 * Math.sin(x * 0.31 + z * 0.23) + 0.18 * Math.cos(x * 0.07 - z * 0.3);

const GLSL_COMMON = /* glsl */ `
  uniform float uLoad, uCo, uTau, uShake, uDip, uSlipAmt, uW, uWaves, uPast, uRup;
  uniform vec3 uHypo, uSlip;
  float faultS(vec3 p) { return p.x * sin(uDip) - p.y * cos(uDip); }
  float envl(float x, float rise, float dec) { return x < 0.0 ? 0.0 : (1.0 - exp(-x / rise)) * exp(-x / dec); }
  vec3 elastic(vec3 p, float side) {
    float s = faultS(p);
    float a = atan(s / uW) / 3.14159;
    float f = uLoad * (-a) + uCo * (-0.5 * side + a);
    return uSlip * f * uSlipAmt;
  }
  vec3 motion(vec3 p) {
    vec3 d = p - uHypo;
    float R = max(length(d), 0.5);
    vec3 rad = d / R;
    float tp = uTau - R / ${VP.toFixed(1)}, ts = uTau - R / ${VS.toFixed(1)};
    vec2 e = p.xz - uHypo.xz;
    float Rs = max(length(e), 0.5);
    float tr = uTau - ${(HYPO_DEPTH / VS).toFixed(2)} - Rs / ${VR.toFixed(1)};
    float geo = 10.0 / max(R, 6.0);
    float P = envl(tp, 0.08, 1.0) * sin(6.283 * 2.0 * tp) * 0.35 * geo;
    float S = envl(ts, 0.1, 1.4) * sin(6.283 * 1.2 * ts) * 0.8 * geo;
    float depthF = exp(min(p.y, 0.0) / 4.0);
    float Rw = envl(tr, 0.3, 3.0) * depthF * sqrt(10.0 / max(Rs, 8.0));
    float ph = 6.283 * 0.55 * tr;
    vec2 hd = e / Rs;
    vec3 sdir = normalize(cross(rad, vec3(0.0, 0.0, 1.0)) + vec3(0.0, 0.001, 0.0));
    vec3 m = rad * P + sdir * S + (vec3(0.0, 1.0, 0.0) * sin(ph) + vec3(hd.x, 0.0, hd.y) * cos(ph) * 0.7) * Rw;
    return m * uShake;
  }
`;

/** 给 MeshStandardMaterial 注入：弹性形变 + 地震波位移 + 岩层/波前着色 */
function makeDeformMaterial(U, side, kind) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.92, metalness: 0, color: 0xffffff });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.uniforms.uSide = { value: side };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        ${GLSL_COMMON}
        uniform float uSide;
        varying vec3 vRest;
        varying float vUpN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRest = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vUpN = normal.y;
        transformed += elastic(vRest, uSide) + motion(vRest);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        ${GLSL_COMMON}
        uniform float uSide;
        varying vec3 vRest;
        varying float vUpN;
        float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        vec3 strata(vec3 p) {
          // 上盘地层在历次地震中已被错开 (uPast)
          float y = p.y + (uSide < 0.0 ? -uPast * uSlip.y : 0.0);
          float z2 = p.z + (uSide < 0.0 ? -uPast * uSlip.z : 0.0);
          float wob = 0.35 * sin(p.x * 0.21 + z2 * 0.3) + 0.2 * sin(p.x * 0.53 - z2 * 0.2);
          float yy = y + wob;
          vec3 c;
          if (yy > -0.9) c = vec3(0.36, 0.26, 0.17);
          else if (yy > -2.6) c = vec3(0.72, 0.60, 0.40);
          else if (yy > -3.6) c = vec3(0.45, 0.43, 0.42);
          else if (yy > -5.6) c = vec3(0.80, 0.74, 0.60);
          else if (yy > -6.4) c = vec3(0.52, 0.38, 0.30);
          else if (yy > -8.8) c = vec3(0.64, 0.64, 0.60);
          else if (yy > -10.0) c = vec3(0.40, 0.36, 0.34);
          else c = mix(vec3(0.58, 0.50, 0.50), vec3(0.42, 0.40, 0.44), smoothstep(-12.0, -26.0, yy));
          float speck = h21(floor(p.xy * 6.0));
          c *= 0.9 + 0.18 * speck;
          return c;
        }
        vec3 topColor(vec3 p) {
          float x = p.x - (uSide < 0.0 ? uPast * uSlip.x : 0.0);
          float z = p.z - (uSide < 0.0 ? uPast * uSlip.z : 0.0);
          vec2 cell = floor(vec2(x * 0.22 + z * 0.05, z * 0.25));
          float r = h21(cell);
          vec3 c = mix(vec3(0.33, 0.45, 0.22), vec3(0.52, 0.55, 0.28), r);
          if (r > 0.82) c = vec3(0.55, 0.47, 0.30);
          return c;
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        ${kind === 'road'
          ? `diffuseColor.rgb = vec3(0.16, 0.16, 0.17);
             if (abs(vRest.z - (${ROAD_Z.toFixed(1)})) < 0.07 && fract(vRest.x * 0.6) < 0.5) diffuseColor.rgb = vec3(0.95, 0.9, 0.6);`
          : 'diffuseColor.rgb = vUpN > 0.5 ? topColor(vRest) : strata(vRest);'}
        `)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float s = faultS(vRest);
          // 断层面的迹线
          if (vUpN < 0.5 && abs(s) < 0.22 && vRest.y < -0.3) {
            diffuseColor.rgb *= 0.25;
            // 破裂前锋沿断层扩展
            vec3 dh = vRest - uHypo;
            float front = length(dh) - uRup;
            totalEmissiveRadiance += vec3(1.0, 0.75, 0.3) * 2.5 * smoothstep(0.0, -1.0, front) * exp(-max(-front, 0.0) * 0.25) * step(0.001, uRup) * (1.0 - smoothstep(4.0, 8.0, uTau));
          }
          // 应力积累：锁定断层附近的弹性应变能
          float stress = uLoad * (1.0 - uCo) * exp(-abs(s) / 3.0) * exp(-pow((vRest.y + ${HYPO_DEPTH.toFixed(1)}) / 9.0, 2.0));
          totalEmissiveRadiance += vec3(1.0, 0.22, 0.08) * stress * 0.9;
          // 地震波前
          vec3 d = vRest - uHypo;
          float R = length(d);
          float ringP = exp(-pow((uTau - R / ${VP.toFixed(1)}) / 0.09, 2.0));
          float ringS = exp(-pow((uTau - R / ${VS.toFixed(1)}) / 0.13, 2.0));
          float Rs = length(vRest.xz - uHypo.xz);
          float tr = uTau - ${(HYPO_DEPTH / VS).toFixed(2)} - Rs / ${VR.toFixed(1)};
          float ringR = exp(-pow(tr / 0.45, 2.0)) * exp(min(vRest.y, 0.0) / 3.0);
          totalEmissiveRadiance += uWaves * (vec3(0.1, 0.45, 1.0) * ringP * 0.75 + vec3(1.0, 0.42, 0.05) * ringS * 0.75 + vec3(0.7, 0.2, 1.0) * ringR * 0.7);
        }`);
  };
  return mat;
}

export default class EarthquakeScene extends SceneBase {
  static timeline = true;
  static bloom = { strength: 0.55, radius: 0.5, threshold: 0.78 };
  static info = {
    title: '地震',
    subtitle: '板块运动 · 弹性回跳 · 地震波',
    note: '震级(M)描述地震释放的能量，每增加 1 级能量约增大 32 倍；烈度描述某地受破坏的程度，同一次地震离震中越远烈度越低。浅源地震(<70 km)虽然震级相同，破坏往往更大。演示中形变与滑移被放大了约 500 倍。',
  };
  static chart = { title: '地震台站记录 (地震图)', h: 150 };
  static stages = [
    {
      title: '板块运动 · 应力积累',
      text: '地球表层由十几块岩石圈板块拼成，它们以每年几厘米的速度相互挤压、拉张或错动。断层被摩擦力"锁住"时，两侧岩石像被掰弯的尺子一样发生弹性变形，应变能在断层附近(红色区域)日积月累，可持续数十到数百年。',
      cam: [34, 26, 52], target: [0, -6, -8],
    },
    {
      title: '断层破裂 · 震源与震中',
      text: '当积累的应力超过岩石强度或断层摩擦力，断层突然滑动，两侧岩石"弹回"原状——这就是弹性回跳。破裂起始点叫震源，震源正上方的地面叫震中。一次 7 级地震的破裂可长达数十公里，错动数米，只需数十秒。',
      cam: [2, 4, 44], target: [-8, -8, 0],
    },
    {
      title: 'P 波 (纵波) 最先到达',
      text: 'P 波是压缩波，质点振动方向与传播方向一致(一推一拉)，速度约 6 km/s，能穿过固体、液体和气体。它最先到达，人感到上下颠簸。地震预警就是利用 P 波与破坏性更强的 S 波之间的时间差。',
      cam: [6, 6, 78], target: [2, -10, -4],
    },
    {
      title: 'S 波 (横波) 随后到达',
      text: 'S 波是剪切波，质点振动方向与传播方向垂直，速度约 3.5 km/s，只能在固体中传播。它振幅更大，人感到左右摇晃。S 波与 P 波到达的时间差 × 约 8 = 震中距(km)，三个以上台站就能定位震中。',
      cam: [16, 10, 76], target: [4, -9, -4],
    },
    {
      title: '面波 · 地表破坏',
      text: '体波到达地表后激发沿地面传播的面波(瑞利波使地面像海浪一样滚动，勒夫波使地面水平扭动)。面波速度最慢，但振幅最大、持续最久，是房屋倒塌、道路断裂的主要元凶。',
      cam: [-30, 15, 34], target: [-8, 0, -10],
    },
    {
      title: '余震 · 新的平衡',
      text: '主震后断层附近的应力重新调整，引发一连串较小的余震，可持续数月甚至数年。断层两侧永久错开，地层被切断、道路被错断；而板块运动不会停止，应力又开始新一轮积累——这就是"地震周期"。',
      cam: [42, 30, 50], target: [0, -6, -8],
    },
  ];

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 48;
    this.camera.position.set(34, 26, 52);
    this.targetPos.set(0, -6, -8);
    this.controlCfg = { minDistance: 12, maxDistance: 180 };

    s.add(makeSky(0x1d2a40, 0x6d7d92, { exponent: 0.8 }));
    s.fog = new THREE.Fog(0x4a5668, 140, 380);
    s.add(new THREE.HemisphereLight(0xdde8ff, 0x3a3228, 1.25));
    const sun = new THREE.DirectionalLight(0xfff0dc, 2.0);
    sun.position.set(30, 50, 40);
    s.add(sun);

    this.U = {
      uLoad: { value: 0 }, uCo: { value: 0 }, uTau: { value: -10 }, uShake: { value: 1 },
      uDip: { value: 0 }, uSlipAmt: { value: SLIP_VIS }, uW: { value: LOCK_W }, uWaves: { value: 1 },
      uHypo: { value: new THREE.Vector3() }, uSlip: { value: new THREE.Vector3() },
      uPast: { value: 1.8 }, uRup: { value: 0 },
    };

    this.blockGroup = new THREE.Group();
    s.add(this.blockGroup);

    // 底部平台阴影
    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(70, 48),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(0, -DEPTH - 1.5, -12);
    s.add(shadow);

    // ---- houses ----
    this.houses = [];
    const wallMat = new THREE.MeshStandardMaterial({ color: 0xe8e0d0, roughness: 0.9 });
    const roofMats = [0xa0463a, 0x5b6a80, 0x8a5a3a].map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.8, flatShading: true }));
    const roofGeo = new THREE.ConeGeometry(0.95, 0.7, 4);
    roofGeo.rotateY(Math.PI / 4);
    const spots = [];
    for (let i = 0; i < 26; i++) {
      let x, z, ok;
      let tries = 0;
      do {
        x = rand(-36, 36); z = rand(-21, -2);
        ok = Math.abs(x) > 2.2 && Math.abs(z - ROAD_Z) > 1.8 && Math.hypot(x - STATION.x, z - STATION.z) > 4
          && spots.every((p) => Math.hypot(p[0] - x, p[1] - z) > 2.6);
      } while (!ok && ++tries < 50);
      spots.push([x, z]);
      const g = new THREE.Group();
      const hgt = rand(0.8, 1.6);
      const body = new THREE.Mesh(new THREE.BoxGeometry(1.3, hgt, 1.3), wallMat);
      body.position.y = hgt / 2;
      const roof = new THREE.Mesh(roofGeo, roofMats[i % 3]);
      roof.position.y = hgt + 0.35;
      g.add(body, roof);
      g.rotation.y = rand(-0.3, 0.3);
      s.add(g);
      this.houses.push({ g, rest: new THREE.Vector3(x, relief(x, z), z), side: 0, peak: 0, fall: 0, fallDir: rand(0, Math.PI * 2), ry: g.rotation.y });
    }

    // ---- seismic station ----
    const st = new THREE.Group();
    const hut = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.1, 1.4), new THREE.MeshStandardMaterial({ color: 0xdfe6ee }));
    hut.position.y = 0.55;
    const ant = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.4), new THREE.MeshStandardMaterial({ color: 0x9aa6b2 }));
    ant.position.set(0.6, 1.9, 0);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.16, 12, 8), new THREE.MeshBasicMaterial({ color: 0xff4040 }));
    lamp.position.set(0.6, 3.1, 0);
    st.add(hut, ant, lamp);
    s.add(st);
    this.station = { g: st, rest: new THREE.Vector3(STATION.x, relief(STATION.x, STATION.z), STATION.z), lamp };

    // ---- 质点振动示意 (一排小球) ----
    this.beadN = 15;
    this.beads = this.addPoints(this.beadN, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.beads.points.renderOrder = 50;
    this.beadLabel = makeDynLabel({ worldH: 1.8, width: 420, fontSize: 26 });
    s.add(this.beadLabel);

    // ---- hypocenter / epicenter markers ----
    this.hypoSpr = new THREE.Sprite(new THREE.SpriteMaterial({
      map: softTexture(), color: 0xffd080, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
    }));
    this.hypoSpr.renderOrder = 60;
    s.add(this.hypoSpr);
    this.epiRing = new THREE.Mesh(
      new THREE.RingGeometry(0.8, 1.1, 40),
      new THREE.MeshBasicMaterial({ color: 0xffd080, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthTest: false }),
    );
    this.epiRing.rotation.x = -Math.PI / 2;
    this.epiRing.renderOrder = 61;
    s.add(this.epiRing);
    const dl = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]);
    this.epiLine = new THREE.Line(dl, new THREE.LineDashedMaterial({ color: 0xffe0a0, dashSize: 0.6, gapSize: 0.4, transparent: true, opacity: 0.7, depthTest: false }));
    this.epiLine.renderOrder = 59;
    s.add(this.epiLine);
    this.quakeLight = new THREE.PointLight(0xffc070, 0, 60, 1.5);
    s.add(this.quakeLight);

    // ---- plate motion arrows ----
    this.plateArrows = new THREE.Group();
    s.add(this.plateArrows);

    // ---- aftershock flashes ----
    this.after = this.addPoints(24, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.after.points.renderOrder = 55;
    this.ad = Array.from({ length: 24 }, () => ({ life: 0 }));

    // ---- dust from collapsing houses ----
    this.dust = this.addPoints(200, softTexture());
    this.dd = Array.from({ length: 200 }, () => ({ life: 0 }));

    this.faultKey = 'thrust';
    this.labelsDyn = [];
    this._buildFault();

    this.mode = 'load';      // load | quake
    this.loadT = 0;
    this.tau = -10;
    this.trace = [];
    this.traceT = 0;
  }

  /* ---------------- geometry ---------------- */

  _buildFault() {
    const F = FAULTS[this.faultKey];
    const dip = THREE.MathUtils.degToRad(F.dip);
    this.dip = dip;
    const U = this.U;
    U.uDip.value = dip;
    const cot = F.dip === 90 ? 0 : 1 / Math.tan(dip);
    const hypo = new THREE.Vector3(-HYPO_DEPTH * cot, -HYPO_DEPTH, -0.02);
    U.uHypo.value.copy(hypo);
    this.hypo = hypo;
    // 上盘 (x<断层) 相对位移方向
    if (this.faultKey === 'thrust') U.uSlip.value.set(Math.cos(dip), Math.sin(dip), 0);
    else if (this.faultKey === 'normal') U.uSlip.value.set(-Math.cos(dip), -Math.sin(dip), 0);
    else U.uSlip.value.set(0, 0, -1);

    // rebuild blocks
    for (const m of this.blockGroup.children) { m.geometry.dispose(); m.material.dispose(); }
    this.blockGroup.clear();
    for (const side of [-1, 1]) {
      const geo = new THREE.BoxGeometry(1, 1, 1, 56, 30, 26);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const u = p.getX(i) + 0.5, v = p.getY(i) + 0.5, w = p.getZ(i) + 0.5;
        const y = -DEPTH + v * DEPTH;
        const z = ZB + w * -ZB;
        const xf = y * cot;
        const x = side < 0 ? -W + (xf + W) * u : xf + (W - xf) * u;
        p.setXYZ(i, x, v > 0.999 ? relief(x, z) : y, z);
      }
      geo.computeVertexNormals();
      // 法线用于区分顶面/侧面：box 每个面顶点独立，重算不影响
      const mesh = new THREE.Mesh(geo, makeDeformMaterial(U, side, 'rock'));
      this.blockGroup.add(mesh);
      // road strip
      const x0 = side < 0 ? -W : 0.12, x1 = side < 0 ? -0.12 : W;
      const rg = new THREE.PlaneGeometry(x1 - x0, 1.3, 80, 1);
      rg.rotateX(-Math.PI / 2);
      const rp = rg.attributes.position;
      for (let i = 0; i < rp.count; i++) {
        const x = rp.getX(i) + (x0 + x1) / 2, z = rp.getZ(i) + ROAD_Z;
        rp.setXYZ(i, x, relief(x, z) + 0.06, z);
      }
      rg.computeVertexNormals();
      this.blockGroup.add(new THREE.Mesh(rg, makeDeformMaterial(U, side, 'road')));
    }
    for (const h of this.houses) h.side = this._side(h.rest);
    this.station.side = this._side(this.station.rest);

    // markers
    this.hypoSpr.position.copy(hypo).setZ(0.3);
    this.hypoSpr.scale.setScalar(3);
    const epi = new THREE.Vector3(hypo.x, relief(hypo.x, 0) + 0.2, -0.2);
    this.epi = epi;
    this.epiRing.position.copy(epi);
    this.epiLine.geometry.setFromPoints([hypo.clone().setZ(0.3), epi.clone().setZ(0.3)]);
    this.epiLine.computeLineDistances();

    // labels
    for (const l of this.labelsDyn) { this.scene.remove(l); this.labels.splice(this.labels.indexOf(l), 1); }
    this.labelsDyn = [
      this.addLabel(`震源 · 深 ${HYPO_DEPTH} km`, hypo.x - 7, hypo.y - 1.5, 1, { worldH: 1.6, stages: [1, 2, 3] }),
      this.addLabel('震中', epi.x - 3, epi.y + 3, 0, { worldH: 1.6, stages: [1, 2, 3, 4] }),
      this.addLabel(`${F.name} · ${F.desc}`, -8, 5.5, -14, { worldH: 1.8, stages: [0, 5] }),
      this.addLabel('断层锁定 · 应变能积累', hypo.x + 6, -7, 1, { worldH: 1.6, stages: [0] }),
      this.addLabel('P 波 6 km/s', 18, -20, 1, { worldH: 1.6, stages: [2] }),
      this.addLabel('S 波 3.5 km/s', 12, -24, 1, { worldH: 1.6, stages: [3] }),
      this.addLabel('面波 · 房屋倒塌', -24, 4, -6, { worldH: 1.8, stages: [4] }),
      this.addLabel('地震台站', STATION.x, 5.2, STATION.z, { worldH: 1.5, stages: [2, 3, 4] }),
      this.addLabel('道路被错断 · 地层错开', 4, 3.4, ROAD_Z, { worldH: 1.6, stages: [5] }),
    ];
    this._buildArrows();
  }

  _buildArrows() {
    this.plateArrows.clear();
    const mat = new THREE.MeshBasicMaterial({ color: 0xffd27a, transparent: true, opacity: 0.8, depthTest: false });
    const mk = (x, z, dir) => {
      const g = new THREE.Group();
      const shaft = new THREE.Mesh(new THREE.BoxGeometry(5, 0.25, 1.1), mat);
      const head = new THREE.Mesh(new THREE.ConeGeometry(1.4, 2.4, 3), mat);
      head.rotation.z = -Math.PI / 2;
      head.position.x = 3.6;
      g.add(shaft, head);
      g.position.set(x, 3.2, z);
      g.rotation.y = Math.atan2(-dir[1], dir[0]);
      g.traverse((o) => { o.renderOrder = 70; });
      this.plateArrows.add(g);
    };
    if (this.faultKey === 'thrust') { mk(-30, -12, [1, 0]); mk(30, -12, [-1, 0]); }
    else if (this.faultKey === 'normal') { mk(-24, -12, [-1, 0]); mk(24, -12, [1, 0]); }
    else { mk(-20, -12, [0, -1]); mk(20, -12, [0, 1]); }
  }

  _side(p) { return p.x * Math.sin(this.dip) - p.y * Math.cos(this.dip) < 0 ? -1 : 1; }

  /* ---------------- physics (CPU mirror of shader) ---------------- */

  _elastic(p, side, out) {
    const s = p.x * Math.sin(this.dip) - p.y * Math.cos(this.dip);
    const a = Math.atan(s / LOCK_W) / Math.PI;
    const f = this.U.uLoad.value * -a + this.U.uCo.value * (-0.5 * side + a);
    return out.copy(this.U.uSlip.value).multiplyScalar(f * SLIP_VIS);
  }

  _motion(p, tau, out) {
    const env = (x, r, d) => (x < 0 ? 0 : (1 - Math.exp(-x / r)) * Math.exp(-x / d));
    const d = p.clone().sub(this.hypo);
    const R = Math.max(d.length(), 0.5);
    const rad = d.divideScalar(R);
    const tp = tau - R / VP, ts = tau - R / VS;
    const ex = p.x - this.hypo.x, ez = p.z - this.hypo.z;
    const Rs = Math.max(Math.hypot(ex, ez), 0.5);
    const tr = tau - HYPO_DEPTH / VS - Rs / VR;
    const geo = 10 / Math.max(R, 6);
    const P = env(tp, 0.08, 1.0) * Math.sin(2 * Math.PI * 2 * tp) * 0.35 * geo;
    const S = env(ts, 0.1, 1.4) * Math.sin(2 * Math.PI * 1.2 * ts) * 0.8 * geo;
    const Rw = env(tr, 0.3, 3.0) * Math.exp(Math.min(p.y, 0) / 4) * Math.sqrt(10 / Math.max(Rs, 8));
    const ph = 2 * Math.PI * 0.55 * tr;
    const sdir = new THREE.Vector3().crossVectors(rad, new THREE.Vector3(0, 0, 1)).normalize();
    out.copy(rad).multiplyScalar(P).addScaledVector(sdir, S);
    out.y += Math.sin(ph) * Rw;
    out.x += (ex / Rs) * Math.cos(ph) * 0.7 * Rw;
    out.z += (ez / Rs) * Math.cos(ph) * 0.7 * Rw;
    return { P, S, Rw, tp, ts, tr };
  }

  /* ---------------- controls / stages ---------------- */

  getControls() {
    return [{
      label: '断层类型',
      value: this.faultKey,
      options: Object.entries(FAULTS).map(([k, f]) => ({ value: k, label: f.name })),
      set: (v) => { this.faultKey = v; this._buildFault(); this.setStage(0); },
    }];
  }

  reset() {
    this.setStage(0);
  }

  onStage(i) {
    this.trace.length = 0;
    this.traceT = 0;
    for (const h of this.houses) { h.peak = 0; h.fall = 0; }
    for (const d of this.dd) d.life = 0;
    if (i === 0) {
      this.mode = 'load';
      this.loadT = 0;
      this.tau = -10;
    } else {
      this.mode = 'quake';
      this.tau = STAGE_TAU[i];
      // 跳转时预填地震图，并补算房屋已经历的最大晃动
      for (let t = 0; t < this.tau; t += 1 / 30) this._record(t);
      const m = new THREE.Vector3();
      for (const h of this.houses) {
        for (let t = 0; t < this.tau; t += 0.05) h.peak = Math.max(h.peak, (this._motion(h.rest, t, m), m.length()));
        if (h.peak > COLLAPSE) h.fall = 1;
      }
    }
  }

  _autoStage(i) {
    if (i === this.stage) return;
    this.stage = i;
    this.stageT = 0;
    this.stageDirty = true;
    this._applyLabels();
  }

  _record(tau) {
    const m = new THREE.Vector3();
    const r = this._motion(this.station.rest, tau, m);
    const noise = (Math.random() - 0.5) * 0.015;
    this.trace.push([tau, m.x * 0.8 + m.y * 0.6 + noise, r]);
    if (this.trace.length > 2000) this.trace.shift();
  }

  /* ---------------- update ---------------- */

  update(dt) {
    super.update(dt);
    const U = this.U;
    const t = this.t;

    if (this.mode === 'load') {
      this.loadT += dt;
      const k = clamp01(this.loadT / T_LOAD);
      U.uLoad.value = k * k * (3 - 2 * k);
      U.uCo.value = 0;
      U.uTau.value = -10;
      U.uRup.value = 0;
      this.traceT += dt;
      while (this.traceT > 1 / 30) { this.traceT -= 1 / 30; this.trace.push([this.t, (Math.random() - 0.5) * 0.02, null]); if (this.trace.length > 2000) this.trace.shift(); }
      if (this.loadT >= T_LOAD + 0.8) {
        this.mode = 'quake';
        this.tau = 0;
        this.trace.length = 0;
        this._autoStage(1);
      }
    } else {
      const prev = this.tau;
      this.tau += dt * SLOW;
      for (let tt = Math.ceil(prev * 30) / 30; tt < this.tau; tt += 1 / 30) this._record(tt);
      U.uLoad.value = 1;
      U.uCo.value = clamp01(this.tau / 1.6);
      U.uCo.value = U.uCo.value * U.uCo.value * (3 - 2 * U.uCo.value);
      U.uTau.value = this.tau;
      U.uRup.value = this.tau * 2.8;
      let si = 1;
      for (let i = 1; i < STAGE_TAU.length; i++) if (this.tau >= STAGE_TAU[i]) si = i;
      this._autoStage(si);
      if (this.tau > TAU_END) {
        this.setStage(0);
        this.stageDirty = true;
      }
    }

    // ---- markers ----
    const q = this.mode === 'quake' ? this.tau : -1;
    const burst = q >= 0 ? Math.exp(-q * 1.2) : 0;
    this.hypoSpr.material.opacity = q >= 0 ? 0.5 + 0.5 * burst : 0.35 + 0.25 * U.uLoad.value * (0.5 + 0.5 * Math.sin(t * 6));
    this.hypoSpr.scale.setScalar(2.2 + burst * 4);
    this.quakeLight.position.copy(this.hypo).setZ(3);
    this.quakeLight.intensity = burst * 250;
    this.epiRing.material.opacity = q >= 0 ? 0.9 : 0.25;
    this.epiRing.scale.setScalar(1 + (q >= 0 ? (q * 1.5) % 3 : 0));
    this.flash = burst * 0.25;
    this.plateArrows.visible = this.stage === 0 || this.stage === 5;
    this.plateArrows.children.forEach((g, i) => {
      g.children.forEach((m) => { m.material.opacity = 0.5 + 0.35 * Math.sin(t * 3 + i); });
    });

    // ---- houses ----
    const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3();
    for (const h of this.houses) {
      this._elastic(h.rest, h.side, tmp);
      if (q >= 0) {
        this._motion(h.rest, q, tmp2);
        tmp.add(tmp2);
        const a = tmp2.length();
        if (a > h.peak) h.peak = a;
        if (h.peak > COLLAPSE && h.fall < 1) {
          if (h.fall === 0) this._spawnDust(h.rest);
          h.fall = Math.min(1, h.fall + dt * 0.8);
        }
      }
      h.g.position.copy(h.rest).add(tmp);
      const f = h.fall;
      h.g.rotation.set(Math.cos(h.fallDir) * f * 1.1, h.ry, Math.sin(h.fallDir) * f * 1.1);
      h.g.position.y -= f * 0.6;
      h.g.scale.set(1, 1 - f * 0.55, 1);
    }
    // station + beads
    this._elastic(this.station.rest, this.station.side, tmp);
    let wave = null;
    if (q >= 0) wave = this._motion(this.station.rest, q, tmp2); else tmp2.set(0, 0, 0);
    this.station.g.position.copy(this.station.rest).add(tmp).add(tmp2);
    this.station.lamp.material.color.setHex(q >= 0 && tmp2.length() > 0.05 ? (Math.sin(t * 20) > 0 ? 0xff3030 : 0x401010) : 0x802020);

    const bx0 = STATION.x - 7, by = relief(STATION.x, -2) + 3.2, bz = -1.5;
    let kind = '质点静止';
    if (wave) {
      const aP = Math.abs(wave.P), aS = Math.abs(wave.S), aR = Math.abs(wave.Rw);
      if (Math.max(aP, aS, aR) > 0.01) kind = aR > aS && aR > aP ? '面波：地面滚动 (椭圆运动)' : aS > aP ? 'S 波：垂直于传播方向振动' : 'P 波：沿传播方向推拉';
    }
    const dirToStation = this.station.rest.clone().sub(this.hypo).normalize();
    for (let i = 0; i < this.beadN; i++) {
      const bp = new THREE.Vector3(bx0 + i, by, bz);
      const mp = new THREE.Vector3();
      if (q >= 0) {
        const probe = new THREE.Vector3(STATION.x + (i - 7) * 0.9, 0, STATION.z);
        probe.addScaledVector(dirToStation, 0);
        this._motion(probe, q, mp);
      }
      bp.addScaledVector(mp, 2.2);
      this.beads.set(i, bp.x, bp.y, bp.z, 0.9, 0.7, 0.9, 1.0, q >= 0 && this.stage >= 2 ? 0.95 : 0.25);
    }
    this.beads.commit();
    this.beadLabel.position.set(STATION.x, by + 1.6, bz);
    this.beadLabel.visible = this.labelsOn && this.stage >= 2 && this.stage <= 4;
    this.beadLabel.userData.set(kind);

    // ---- aftershocks ----
    if (this.stage === 5 && Math.random() < dt * 1.8) {
      const a = this.ad.find((x) => x.life <= 0);
      if (a) {
        const depth = rand(3, 18);
        const cot = this.faultKey === 'strike' ? 0 : 1 / Math.tan(this.dip);
        a.x = -depth * cot + rand(-1, 1); a.y = -depth; a.z = rand(0.2, 0.4); a.life = 0.8; a.s = rand(1, 2.4);
      }
    }
    for (let i = 0; i < this.ad.length; i++) {
      const a = this.ad[i];
      if (a.life > 0) a.life -= dt;
      const k = Math.max(0, a.life / 0.8);
      this.after.set(i, a.x || 0, a.y || -50, a.z || 0, (a.s || 1) * (1 + (1 - k) * 2), 1.0, 0.8, 0.45, k);
    }
    this.after.commit();

    // ---- dust ----
    for (let i = 0; i < this.dd.length; i++) {
      const d = this.dd[i];
      if (d.life > 0) {
        d.life -= dt;
        d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
        d.vy *= 0.98;
      }
      const k = Math.max(0, d.life / 3);
      this.dust.set(i, d.x || 0, d.y || -60, d.z || 0, 1.6 + (1 - k) * 2.5, 0.72, 0.66, 0.58, k * 0.45);
    }
    this.dust.commit();
  }

  _spawnDust(p) {
    let n = 0;
    for (const d of this.dd) {
      if (d.life > 0) continue;
      d.x = p.x + rand(-0.6, 0.6); d.y = p.y + rand(0.2, 1); d.z = p.z + rand(-0.6, 0.6);
      d.vx = rand(-0.5, 0.5); d.vy = rand(0.3, 1.1); d.vz = rand(-0.5, 0.5);
      d.life = rand(2, 3);
      if (++n > 8) break;
    }
  }

  /* ---------------- chart ---------------- */

  drawChart(ctx, w, h) {
    const span = 26;
    const tNow = this.mode === 'quake' ? this.tau : this.t;
    const t0 = this.mode === 'quake' ? Math.max(-2, tNow - span) : tNow - span;
    const f = frame(ctx, w, h, {
      x: [t0, t0 + span], y: [-0.9, 0.9], xTicks: [], yTicks: [0], yFmt: () => '',
      pad: { l: 10, r: 8, t: 8, b: 16 },
    });
    const { X, Y } = f;
    // time ticks
    for (let s = Math.ceil(t0 / 5) * 5; s <= t0 + span; s += 5) {
      if (this.mode === 'quake') label(ctx, `${s}s`, X(s), f.y0 + 8, C.dim, 'center');
    }
    const pts = [];
    for (const [tt, v] of this.trace) if (tt >= t0) pts.push([X(tt), Y(Math.max(-0.9, Math.min(0.9, v * 1.6)))]);
    polyline(ctx, pts, C.white, 1.2);
    if (this.mode === 'quake') {
      const R = this.station.rest.distanceTo(this.hypo);
      const tP = R / VP, tS = R / VS;
      const Rs = Math.hypot(STATION.x - this.hypo.x, STATION.z - this.hypo.z);
      const tR = HYPO_DEPTH / VS + Rs / VR;
      const mark = (tt, txt, col) => {
        if (tt > tNow || tt < t0) return;
        polyline(ctx, [[X(tt), f.y1], [X(tt), f.y0]], col, 1, [3, 3]);
        label(ctx, txt, X(tt) + 3, f.y1 + 6, col);
      };
      mark(0, '发震', C.yellow);
      mark(tP, 'P', C.blue);
      mark(tS, 'S', C.orange);
      mark(tR, '面波', C.purple);
      if (tNow > tS) {
        label(ctx, `S−P = ${(tS - tP).toFixed(1)} s → 距离 ≈ 8×${(tS - tP).toFixed(1)} ≈ ${(8 * (tS - tP)).toFixed(0)} km`, f.x0 + 4, f.y0 - 8, C.text);
      }
    } else {
      label(ctx, '背景微震噪声 · 断层闭锁中…', f.x0 + 6, f.y0 - 8, C.dim);
    }
  }

  getStatus() {
    if (this.mode === 'load') {
      return { label: '断层应力', progress: this.U.uLoad.value, text: `积累中 ${Math.round(this.U.uLoad.value * 100)} %` };
    }
    return { label: '主震', progress: clamp01(this.tau / TAU_END), text: `Mw ≈ 7.0 · 释放能量 ≈ 2×10¹⁵ J · ${FAULTS[this.faultKey].name}` };
  }
}
