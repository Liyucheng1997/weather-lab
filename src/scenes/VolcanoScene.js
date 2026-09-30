import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, puffTexture, rand, clamp01 } from '../utils.js';
import { VolumeCloud } from '../lib/volume.js';
import { frame, polyline, label, C } from '../lib/chart.js';

/*
 * 火山：剖面地块 (前表面 z=0 过火山口轴线)
 * 1 单位 ≈ 250 m（地下部分深度压缩示意）
 */
const W = 46, ZB = -32, BOT = -34;
const CH = { x: 0, y: -17, rx: 9, ry: 4.3 };        // 岩浆房
const T_STAGE = [0, 10, 20, 32, 50, 62];
const T_END = 78;
const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

const KINDS = {
  strato: { name: '层状火山', H: 16, R: 28, pw: 1.7, crater: 2.2, craterR: 2.8 },
  shield: { name: '盾状火山', H: 7.5, R: 44, pw: 1.15, crater: 1.0, craterR: 3.5 },
};

function makeHeight(k) {
  return (x, z) => {
    const r = Math.hypot(x, z), th = Math.atan2(-z, x);
    const kk = clamp01(1 - r / k.R);
    let h = k.H * Math.pow(kk, k.pw);
    h += 0.5 * Math.sin(th * 13 + r * 0.45) * kk * (1 - kk) * 4 * (k.H / 16);
    h -= Math.max(0, 1 - r / k.craterR) * k.crater * 1.6;
    const base = 0.35 * Math.sin(x * 0.17) * Math.cos(z * 0.21) + 0.2 * Math.sin(x * 0.41 + z * 0.3);
    return Math.max(h, 0) + base * (1 - kk);
  };
}

const COLUMN_GLSL = /* glsl */ `
  uniform float uCol, uColH, uUmb, uNBL, uBase, uSteam;
  float density(vec3 p) {
    float y = p.y - uBase;
    if (y < 0.0 || uCol < 0.01) return 0.0;
    // 气冲区 + 对流区：随高度卷吸空气而变宽，并向下风向(+x)偏
    vec2 axis = vec2(y * y * 0.0022 + y * 0.04, 0.0);
    float r = length(p.xz - axis);
    float R = 1.2 + y * 0.24;
    float colTop = uColH * uCol;
    // 翻滚的团块：噪声随时间向上平移
    vec3 q = p * 0.075 + vec3(-uTime * 0.015, -uTime * 0.11, 0.0);
    float n = shapeNoise(q);
    float col = saturate((R * (0.7 + 0.65 * n) - r) / (0.3 * R + 0.5)) * (1.0 - smoothstep(colTop - 6.0, colTop, y - n * 5.0));
    // 伞状云：在中性浮力高度水平扩展
    vec2 uc = vec2(uNBL * uNBL * 0.0022 + uNBL * 0.04 + uUmb * 0.35, 0.0);
    float ru = length(p.xz - uc);
    float thick = 3.5 + 3.5 * smoothstep(uUmb, 0.0, ru) + 3.0 * n;
    float umb = saturate((uUmb * (0.8 + 0.35 * n) - ru) / 4.0) * smoothstep(uNBL - thick, uNBL - thick * 0.5, y)
              * (1.0 - smoothstep(uNBL + thick * 0.2, uNBL + thick * 0.8, y));
    float d = max(col, umb * step(0.5, uUmb));
    if (d < 0.01) return 0.0;
    float dn = detailNoise(p * 0.22 + vec3(0.0, -uTime * 0.25, 0.0));
    d = d - dn * 0.35 * (1.0 - d);
    return clamp(d * 2.4, 0.0, 3.0);
  }
`;
const COLUMN_ALBEDO = /* glsl */ `
  vec3 albedo(vec3 p, float d) { return mix(vec3(0.34, 0.31, 0.29), vec3(0.95), uSteam); }
`;
const COLUMN_EMIT = /* glsl */ `
  vec3 emission(vec3 p, float d) {
    float y = p.y - uBase;
    return vec3(1.0, 0.38, 0.08) * exp(-y / 4.5) * uCol * 3.0 * (1.0 - uSteam);
  }
`;

function makeRockMaterial(U, crater) {
  const mat = new THREE.MeshStandardMaterial({ roughness: 0.95, color: 0xffffff });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aH;
        uniform float uInfl;
        varying vec3 vRest; varying vec3 vN; varying float vH;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vRest = transformed; vN = normal; vH = aH;
        float rr = length(transformed.xz);
        transformed.y += uInfl * exp(-rr * rr / 90.0) * clamp((transformed.y + 34.0) / 40.0, 0.0, 1.0);`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uTime, uCh, uLevel, uKind, uFlow, uAsh, uCool;
        uniform vec4 uBlobs[5];
        varying vec3 vRest; varying vec3 vN; varying float vH;
        float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float vnoise(vec2 p) {
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y);
        }
        vec3 magmaCol(vec2 p) {
          float n = vnoise(p * 0.9 + vec2(0.0, uTime * 0.4)) * 0.6 + vnoise(p * 2.3 - vec2(uTime * 0.3, 0.0)) * 0.4;
          return mix(vec3(1.0, 0.18, 0.02), vec3(1.0, 0.75, 0.2), n);
        }
        float conduitX(float y) { return 0.35 * sin(y * 0.35); }
        void crossSection(vec3 p, float hs, inout vec3 col, inout vec3 emit) {
          float d = hs - p.y;
          if (p.y > 0.2 && d >= 0.0) {
            // 火山锥：熔岩与火山碎屑交替堆积(层状)
            float band = fract(d / (uKind > 0.5 ? 0.7 : 1.15) + 0.12 * sin(p.x * 0.6));
            if (uKind > 0.5) col = band < 0.7 ? vec3(0.22, 0.21, 0.22) : vec3(0.35, 0.25, 0.22);
            else col = band < 0.4 ? vec3(0.26, 0.25, 0.26) : (band < 0.8 ? vec3(0.66, 0.55, 0.43) : vec3(0.52, 0.3, 0.22));
          } else {
            float y = p.y + 0.4 * sin(p.x * 0.23);
            if (y > -1.2) col = vec3(0.45, 0.36, 0.26);
            else if (y > -3.5) col = vec3(0.70, 0.62, 0.46);
            else if (y > -5.0) col = vec3(0.47, 0.45, 0.43);
            else if (y > -7.5) col = vec3(0.77, 0.70, 0.56);
            else if (y > -24.0) col = mix(vec3(0.60, 0.53, 0.52), vec3(0.47, 0.44, 0.47), smoothstep(-9.0, -24.0, y));
            else col = vec3(0.30, 0.36, 0.30);        // 地幔
            col *= 0.9 + 0.2 * h21(floor(p.xy * 5.0));
          }
          // 深部：俯冲板块 或 地幔柱
          if (uKind < 0.5) {
            float top = -21.0 - (p.x + 46.0) * 0.36;
            if (p.y < top && p.y > top - 5.0) {
              col = mix(vec3(0.16, 0.2, 0.28), vec3(0.24, 0.29, 0.38), step(0.5, fract((p.x - p.y) * 0.25)));
            }
            // 部分熔融区
            float pm = smoothstep(9.0, 3.0, length((p.xy - vec2(-4.0, -30.0)) * vec2(0.6, 1.0)));
            if (p.y > top) { col = mix(col, vec3(0.55, 0.22, 0.12), pm * 0.8); emit += vec3(0.6, 0.12, 0.02) * pm * 0.5 * (0.6 + 0.4 * vnoise(p.xy * 2.0 + uTime)); }
          } else {
            float w = 5.0 + (p.y + 34.0) * -0.02;
            float plume = smoothstep(w, w - 2.5, abs(p.x)) * smoothstep(-19.0, -26.0, p.y);
            col = mix(col, vec3(0.6, 0.22, 0.1), plume * 0.85);
            emit += vec3(0.8, 0.18, 0.03) * plume * (0.5 + 0.3 * vnoise(p.xy * 1.5 - vec2(0.0, uTime)));
          }
          // 上升的岩浆底辟
          for (int i = 0; i < 5; i++) {
            vec4 b = uBlobs[i];
            float bd = length((p.xy - b.xy) * vec2(1.0, 0.8));
            if (bd < b.z && b.w > 0.0) { col = mix(col, vec3(0.3, 0.05, 0.0), b.w); emit += magmaCol(p.xy) * b.w * 0.6 * smoothstep(b.z, b.z * 0.6, bd); }
          }
          // 岩浆房
          vec2 e = (p.xy - vec2(${CH.x.toFixed(1)}, ${CH.y.toFixed(1)})) / vec2(${CH.rx.toFixed(1)}, ${CH.ry.toFixed(1)});
          float el = length(e);
          if (el < 1.0) {
            float fillY = ${CH.y.toFixed(1)} - ${CH.ry.toFixed(1)} + 2.0 * ${CH.ry.toFixed(1)} * uCh;
            if (p.y < fillY) { col = vec3(0.25, 0.04, 0.0); emit += magmaCol(p.xy) * (1.3 - el * 0.5); }
            else { col = vec3(0.18, 0.12, 0.1); emit += vec3(0.3, 0.06, 0.0) * uCh; }
          } else if (el < 1.12) {
            col = mix(col, vec3(0.15, 0.1, 0.08), 0.7);   // 烘烤边
            emit += vec3(0.5, 0.1, 0.0) * uCh * (1.12 - el) * 5.0;
          }
          // 火山通道 + 岩墙
          float cy0 = ${CH.y.toFixed(1)} + ${CH.ry.toFixed(1)} - 0.5;
          float cw = uKind > 0.5 ? 0.75 : 0.55;
          if (p.y > cy0 && p.y < hs + 0.5 && abs(p.x - conduitX(p.y)) < cw) {
            if (p.y < uLevel) { col = vec3(0.25, 0.04, 0.0); emit += magmaCol(p.xy * 1.5) * 0.9; }
            else col = vec3(0.05, 0.04, 0.04);
          }
          // 侧向岩床(sill)
          if (abs(p.y + 8.0 - 0.15 * p.x) < 0.35 && p.x > 0.5 && p.x < 7.0) {
            float lvl = smoothstep(-13.0, -4.0, uLevel);
            if (p.x < 0.5 + 6.5 * lvl) { col = vec3(0.25, 0.04, 0.0); emit += magmaCol(p.xy) * 0.9; }
          }
        }
        void surface(vec3 p, inout vec3 col, inout vec3 emit, float up) {
          float r = length(p.xz), th = atan(-p.z, p.x);
          float hN = p.y / ${16.0.toFixed(1)};
          vec3 veg = mix(vec3(0.28, 0.40, 0.2), vec3(0.4, 0.46, 0.25), vnoise(p.xz * 0.3));
          vec3 rock = mix(vec3(0.36, 0.3, 0.27), vec3(0.45, 0.38, 0.32), vnoise(p.xz * 0.8));
          float steep = 1.0 - up;
          col = mix(veg, rock, smoothstep(0.25, 0.6, hN + steep * 0.8));
          if (uKind > 0.5) col = mix(vec3(0.2, 0.19, 0.2), veg, smoothstep(20.0, 34.0, r) * 0.8);
          if (uKind < 0.5) col = mix(col, vec3(0.92, 0.94, 0.97), smoothstep(10.5, 12.0, p.y + 0.8 * vnoise(p.xz)) * (1.0 - uAsh));
          col = mix(col, vec3(0.3, 0.29, 0.29), uAsh * smoothstep(55.0, 5.0, length(p.xz - vec2(12.0, 0.0))));
          // 熔岩流：沿坡向下蜿蜒
          for (int i = 0; i < 3; i++) {
            float a0 = uKind > 0.5 ? 0.35 + float(i) * 1.2 : 0.7 + float(i) * 0.9;
            float tc = a0 + 0.18 * sin(r * 0.35 + float(i) * 2.0);
            float dd = abs(mod(th - tc + 3.14159, 6.28318) - 3.14159) * r;
            float wid = (uKind > 0.5 ? 2.0 : 1.2) * (0.6 + 0.4 * smoothstep(0.0, 12.0, r));
            float len = uFlow * (uKind > 0.5 ? 44.0 : 24.0) * (0.75 + 0.25 * float(i));
            if (dd < wid && r < len && r > 1.5) {
              float edge = smoothstep(wid, wid * 0.4, dd);
              float front = smoothstep(len, len - 2.0, r);
              float hot = edge * front * (1.0 - uCool);
              col = mix(col, vec3(0.1, 0.08, 0.08), edge);
              float cr = smoothstep(0.55, 0.9, vnoise(p.xz * 3.0 + vec2(0.0, uTime * 0.2)));
              emit += magmaCol(p.xz * 1.3) * hot * (0.35 + 1.2 * cr + 0.8 * (1.0 - smoothstep(0.0, 6.0, len - r)));
            }
          }
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 emitC = vec3(0.0);
        {
          vec3 cc = diffuseColor.rgb;
          if (vN.z > 0.5) crossSection(vRest, vH, cc, emitC);
          else if (vN.y > 0.2) surface(vRest, cc, emitC, vN.y);
          else {
            float y = vRest.y;
            cc = y > -7.5 ? mix(vec3(0.62, 0.54, 0.42), vec3(0.5, 0.46, 0.42), step(0.5, fract(y * 0.4))) : vec3(0.52, 0.48, 0.48);
            if (y > 0.2 && y < vH + 0.1) cc = vec3(0.4, 0.34, 0.3);
          }
          diffuseColor.rgb = cc;
        }`)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += emitC;`);
  };
  return mat;
}

export default class VolcanoScene extends SceneBase {
  static timeline = true;
  static bloom = { strength: 0.6, radius: 0.55, threshold: 0.72 };
  static info = {
    title: '火山喷发',
    subtitle: '岩浆生成 · 上升 · 增压 · 喷发',
    note: '决定火山"脾气"的关键是岩浆的黏度与含气量：二氧化硅越多、温度越低，岩浆越黏稠，气体越难逸出，喷发越猛烈。全球约 3/4 的活火山分布在环太平洋"火环"的俯冲带上；夏威夷、冰岛等则由地幔柱(热点)或洋中脊形成。',
  };
  static chart = { title: '岩浆房超压 与 喷发柱高度', h: 150 };

  static STAGES_STRATO = [
    {
      title: '板块俯冲 · 地幔部分熔融',
      text: '大洋板块俯冲到大陆板块之下(左下蓝色斜带)。板块中的含水矿物在约 100 km 深处脱水，水进入上方炽热的地幔楔，使岩石熔点降低约数百度而发生部分熔融——岩浆就此诞生。',
      cam: [-24, -12, 64], target: [-12, -24, 0],
    },
    {
      title: '岩浆上升 · 聚集成岩浆房',
      text: '岩浆比周围岩石轻约 10%，在浮力作用下像熔岩灯里的蜡块一样缓慢上升(底辟)，在地下数公里处停留聚集，形成岩浆房。部分岩浆沿裂隙横向侵入，形成岩床、岩墙。',
      cam: [4, -10, 58], target: [0, -14, 0],
    },
    {
      title: '气体出溶 · 压力积累',
      text: '岩浆中溶解着大量水蒸气、CO₂、SO₂。岩浆上升、压力降低时，气体像打开的碳酸饮料一样析出成气泡并迅速膨胀，岩浆房与通道内压力急剧升高：地面鼓胀、火山性地震增多、喷气增强——这些都是火山监测的前兆。',
      cam: [14, 2, 52], target: [0, -3, 0],
    },
    {
      title: '爆发 · 普林尼式喷发柱',
      text: '压力超过上覆岩石强度，岩浆在通道内被气体炸碎成火山灰，以每秒数百米的速度冲出：底部是气冲区，随后卷吸空气受热上升形成对流柱，升到与大气密度相同的高度(可达 20–40 km)后水平扩展成伞状云。火山弹沿抛物线飞出。',
      cam: [70, 26, 118], target: [4, 30, -6],
    },
    {
      title: '熔岩流',
      text: '气体大量逸出后，岩浆溢出火口，沿山坡流下。高黏度的安山质熔岩流动缓慢、易在火口堆积成熔岩穹丘；表层冷却结壳，内部仍炽热，裂缝中透出红光。层层叠叠的火山灰与熔岩，正是层状火山陡峭锥体的来源。',
      cam: [-34, 24, 48], target: [0, 6, -10],
    },
    {
      title: '火山碎屑流 · 火山灰',
      text: '当喷发柱中的火山灰过于浓密、无法被上升气流托住时，喷发柱坍塌，形成数百摄氏度、时速可超 100 km 的火山碎屑流贴地奔涌——这是最致命的火山灾害(如公元 79 年庞贝古城)。火山灰随风飘散，覆盖农田、威胁航空，大规模喷发还能让全球降温。',
      cam: [54, 24, 74], target: [0, 6, -10],
    },
  ];

  static STAGES_SHIELD = [
    {
      title: '地幔柱 · 热点',
      text: '在远离板块边界的地方，来自地幔深处的高温物质柱(地幔柱)上涌，到达浅部后因压力降低而减压熔融，生成高温、低黏度的玄武质岩浆。板块在热点上方移动，就留下一串年龄递变的火山岛链(如夏威夷)。',
      cam: [4, -14, 64], target: [0, -24, 0],
    },
    {
      title: '岩浆上升 · 聚集成岩浆房',
      text: '玄武岩浆温度高达 1100–1200 ℃，二氧化硅含量低(约 50%)，像蜂蜜一样稀，比周围岩石轻，快速上升并在浅部聚集成岩浆房，还会沿裂谷带横向运移。',
      cam: [4, -10, 58], target: [0, -14, 0],
    },
    {
      title: '气体出溶 · 压力积累',
      text: '岩浆同样含有气体，但由于黏度低，气泡能较顺畅地逸出，压力不易积累到爆炸的程度。火山口附近地面缓慢鼓胀、喷气增多，预示着新一轮溢流。',
      cam: [14, 2, 52], target: [0, -3, 0],
    },
    {
      title: '夏威夷式喷发 · 熔岩喷泉',
      text: '低黏度岩浆中的气体在火口附近逸出，把岩浆喷成高达数十到数百米的熔岩喷泉，场面壮观但爆炸性很弱，伴随白色的水汽与二氧化硫烟羽，很少形成高大的火山灰柱。',
      cam: [52, 18, 84], target: [0, 10, -6],
    },
    {
      title: '熔岩流 · 盾状火山',
      text: '稀薄的熔岩能流出数十公里，层层堆积成坡度仅几度、形如战士盾牌的宽缓火山。熔岩流表层冷却后内部继续流动，形成熔岩管；绳状熔岩(pāhoehoe)与渣块熔岩(ʻaʻā)是两种典型形态。',
      cam: [-40, 28, 58], target: [0, 2, -12],
    },
    {
      title: '冷却 · 新的陆地',
      text: '熔岩冷却凝固成玄武岩，一点点扩大火山、甚至造出新的陆地。夏威夷的冒纳罗亚火山从海底算起高逾 9 km，是地球上体积最大的活火山——它全部由一次次溢流的熔岩堆积而成。',
      cam: [50, 30, 80], target: [0, 4, -10],
    },
  ];

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 48;
    this.camera.position.set(46, 24, 96);
    this.targetPos.set(0, 6, -8);
    this.controlCfg = { minDistance: 15, maxDistance: 220 };

    this.sky = makeSky(0x344a6a, 0xa9b4bf, { exponent: 0.8 });
    s.add(this.sky);
    s.fog = new THREE.Fog(0x7d8896, 160, 420);
    this.hemi = new THREE.HemisphereLight(0xdde6f5, 0x40352c, 1.15);
    s.add(this.hemi);
    const sunPos = new THREE.Vector3(-40, 60, 50);
    const sun = new THREE.DirectionalLight(0xfff0dc, 1.9);
    sun.position.copy(sunPos);
    s.add(sun);
    this.magmaLight = new THREE.PointLight(0xff6a20, 0, 50, 1.6);
    this.magmaLight.position.set(0, -15, 8);
    this.ventLight = new THREE.PointLight(0xff7a30, 0, 70, 1.4);
    s.add(this.magmaLight, this.ventLight);

    this.U = {
      uTime: { value: 0 }, uCh: { value: 0.3 }, uLevel: { value: -14 }, uKind: { value: 0 },
      uFlow: { value: 0 }, uAsh: { value: 0 }, uCool: { value: 0 }, uInfl: { value: 0 },
      uBlobs: { value: Array.from({ length: 5 }, () => new THREE.Vector4(0, -50, 0, 0)) },
    };

    this.blockGroup = new THREE.Group();
    s.add(this.blockGroup);

    const shadow = new THREE.Mesh(
      new THREE.CircleGeometry(80, 48),
      new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.25, depthWrite: false }),
    );
    shadow.rotation.x = -Math.PI / 2;
    shadow.position.set(0, BOT - 1.5, -16);
    s.add(shadow);

    // ---- eruption column (volumetric) ----
    this.column = new VolumeCloud({
      min: [-30, 10, -42], max: [80, 72, 34],
      density: COLUMN_GLSL, albedo: COLUMN_ALBEDO, emission: COLUMN_EMIT,
      uniforms: {
        uCol: { value: 0 }, uColH: { value: 50 }, uUmb: { value: 0 }, uNBL: { value: 55 },
        uBase: { value: 13 }, uSteam: { value: 0 },
      },
      sunDir: sunPos.toArray(), sunIntensity: 1.3,
      ambTop: 0x8e97a3, ambBottom: 0x3a3430, sigma: 0.9, lightStep: 1.0, steps: 72, lightSteps: 5, minStep: 0.45,
    });
    s.add(this.column.mesh);

    // ---- particles ----
    this.bubbles = this.addPoints(140, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.bubbles.points.renderOrder = 40;
    this.bd = Array.from({ length: 140 }, () => this._newBubble(true));

    this.bombs = this.addPoints(90, softTexture(), { blending: THREE.AdditiveBlending });
    this.bombs.points.renderOrder = 41;
    this.bmb = Array.from({ length: 90 }, () => ({ life: 0 }));

    this.pyro = this.addPoints(420, puffTexture());
    this.pyro.points.renderOrder = 6;
    this.pd = Array.from({ length: 420 }, () => ({ life: 0 }));

    this.ashfall = this.addPoints(260, softTexture());
    this.af = Array.from({ length: 260 }, () => ({ x: rand(-10, 60), y: rand(10, 55), z: rand(-35, 10), v: rand(2, 4) }));

    // volcanic lightning
    this.boltGeo = new THREE.BufferGeometry();
    this.boltPos = new Float32Array(60 * 6);
    this.boltGeo.setAttribute('position', new THREE.BufferAttribute(this.boltPos, 3));
    this.bolt = new THREE.LineSegments(this.boltGeo, new THREE.LineBasicMaterial({
      color: 0xd8e2ff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthTest: false,
    }));
    this.bolt.frustumCulled = false;
    this.bolt.renderOrder = 45;
    s.add(this.bolt);
    this.boltT = 0;

    this.kind = 'strato';
    this.dynLabels = [];
    this._build();
    this.T = 0;
  }

  getStages() {
    return this.kind === 'strato' ? VolcanoScene.STAGES_STRATO : VolcanoScene.STAGES_SHIELD;
  }

  getControls() {
    return [{
      label: '火山类型',
      value: this.kind,
      rebuild: true,
      options: [{ value: 'strato', label: '层状火山 · 爆发式' }, { value: 'shield', label: '盾状火山 · 溢流式' }],
      set: (v) => { this.kind = v; this._build(); this.setStage(0); },
    }];
  }

  _build() {
    const K = KINDS[this.kind];
    this.K = K;
    this.height = makeHeight(K);
    this.U.uKind.value = this.kind === 'shield' ? 1 : 0;
    for (const m of this.blockGroup.children) { m.geometry.dispose(); m.material.dispose(); }
    this.blockGroup.clear();
    const geo = new THREE.BoxGeometry(1, 1, 1, 120, 44, 44);
    const p = geo.attributes.position;
    const aH = new Float32Array(p.count);
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) + 0.5, v = p.getY(i) + 0.5, w = p.getZ(i) + 0.5;
      const x = -W + u * 2 * W, z = ZB + w * -ZB;
      const h = this.height(x, z);
      aH[i] = h;
      p.setXYZ(i, x, BOT + v * (h - BOT), z);
    }
    geo.setAttribute('aH', new THREE.BufferAttribute(aH, 1));
    geo.computeVertexNormals();
    // 法线重算后前表面仍朝 +z；顶面按坡度
    this.crater = this.height(0, 0);
    this.blockGroup.add(new THREE.Mesh(geo, makeRockMaterial(this.U, this.crater)));
    this.column.uniforms.uBase.value = this.crater + 0.5;

    for (const l of this.dynLabels) { this.scene.remove(l); this.labels.splice(this.labels.indexOf(l), 1); }
    const strato = this.kind === 'strato';
    this.dynLabels = [
      strato
        ? this.addLabel('大洋板块俯冲 → 脱水', -32, -27, 1, { worldH: 1.8, stages: [0] })
        : this.addLabel('地幔柱上涌 → 减压熔融', 12, -29, 1, { worldH: 1.8, stages: [0] }),
      strato ? this.addLabel('地幔部分熔融', 6, -31, 1, { worldH: 1.7, stages: [0] }) : null,
      this.addLabel('岩浆底辟上升', -13, -22, 1, { worldH: 1.7, stages: [0, 1] }),
      this.addLabel('岩浆房', 13, -17, 1, { worldH: 1.8, stages: [1, 2] }),
      this.addLabel('岩床', 10, -7, 1, { worldH: 1.5, stages: [1] }),
      this.addLabel('气泡出溶 · 膨胀增压', -9, -4, 1, { worldH: 1.7, stages: [2] }),
      this.addLabel('火山通道', 5, 3, 1, { worldH: 1.6, stages: [2] }),
      strato ? this.addLabel('伞状云 (中性浮力高度)', 30, 62, 0, { worldH: 3, stages: [3] }) : this.addLabel('熔岩喷泉', 8, 20, 0, { worldH: 2.2, stages: [3] }),
      strato ? this.addLabel('对流上升区', -12, 38, 0, { worldH: 2.4, stages: [3] }) : null,
      strato ? this.addLabel('气冲区', -8, 20, 0, { worldH: 2.2, stages: [3] }) : null,
      this.addLabel('熔岩流', -18, 8, -14, { worldH: 2.2, stages: [4] }),
      strato ? this.addLabel('火山碎屑流', 22, 7, -2, { worldH: 2.4, stages: [5] }) : this.addLabel('新生玄武岩', -26, 5, -12, { worldH: 2.2, stages: [5] }),
    ].filter(Boolean);
  }

  _newBubble(scatter) {
    const inCh = Math.random() < 0.45;
    if (inCh) {
      return { x: rand(-6, 6), y: CH.y + rand(-1, 3), inCh: true, v: rand(0.3, 0.7), s: rand(0.25, 0.5), seed: rand(0, 9) };
    }
    const y = scatter ? rand(CH.y + CH.ry, this.crater || 10) : CH.y + CH.ry;
    return { x: 0, y, inCh: false, v: rand(1.5, 3), s: rand(0.2, 0.4), seed: rand(0, 9) };
  }

  reset() { this.setStage(0); }

  onStage(i) {
    this.T = T_STAGE[i];
    for (const d of this.pd) d.life = 0;
    for (const b of this.bmb) b.life = 0;
  }

  _autoStage(i) {
    if (i === this.stage) return;
    this.stage = i;
    this.stageT = 0;
    this.stageDirty = true;
    this._applyLabels();
  }

  /** 各物理量随时间线 T 的变化 */
  _state(T) {
    const strato = this.kind === 'strato';
    const ch = 0.3 + 0.7 * smooth(3, 20, T) - 0.35 * smooth(34, 60, T);
    const cy0 = CH.y + CH.ry - 0.5;
    const level = T < 32 ? cy0 + (this.crater - 0.5 - cy0) * smooth(10, 31, T) : this.crater + 1;
    const P = T < 32 ? 22 * smooth(8, 32, T) ** 1.4 : 22 * Math.exp(-(T - 32) / 4) + 3;
    const erupt = strato ? smooth(32, 36, T) * (1 - 0.55 * smooth(56, 64, T)) : 0;
    const colH = strato ? 12 + 44 * smooth(32, 44, T) : 0;
    const umb = strato ? 42 * smooth(38, 60, T) : 0;
    const flow = smooth(strato ? 50 : 34, strato ? 64 : 60, T);
    return { ch, level, P, erupt, colH, umb, flow, fountain: !strato ? smooth(32, 34, T) * (1 - smooth(58, 66, T)) : 0 };
  }

  update(dt) {
    super.update(dt);
    const t = this.t;
    this.T += dt;
    if (this.T > T_END) { this.setStage(0); this.stageDirty = true; }
    const T = this.T;
    let si = 0;
    for (let i = 0; i < T_STAGE.length; i++) if (T >= T_STAGE[i]) si = i;
    this._autoStage(si);

    const st = this._state(T);
    this.st = st;
    const U = this.U;
    const strato = this.kind === 'strato';
    U.uTime.value = t;
    U.uCh.value = st.ch;
    U.uLevel.value = st.level;
    U.uFlow.value = st.flow;
    U.uCool.value = smooth(70, 78, T) * 0.7;
    U.uAsh.value = strato ? 0.75 * smooth(38, 72, T) : 0;
    U.uInfl.value = T < 32 ? 1.1 * smooth(18, 32, T) : 1.1 * Math.exp(-(T - 32) / 3);

    // 底辟：在熔融区与岩浆房之间循环上升
    for (let i = 0; i < 5; i++) {
      const ph = ((t * 0.05 + i / 5) % 1);
      const x0 = strato ? -6 + i * 1.3 - 3 : -1 + (i - 2) * 1.1;
      const y = -31 + ph * 13;
      const b = U.uBlobs.value[i];
      b.set(x0 + (strato ? ph * 6 : 0) + Math.sin(ph * 6 + i) * 0.8, y, 1.3 + 0.4 * Math.sin(i * 2.1), T < 30 ? Math.sin(ph * Math.PI) : 0.3 * Math.sin(ph * Math.PI));
    }

    const cu = this.column.uniforms;
    cu.uTime.value = t;
    cu.uCol.value = strato ? st.erupt : 0.5 * st.fountain;
    cu.uColH.value = strato ? st.colH : 16;
    cu.uUmb.value = st.umb;
    cu.uNBL.value = 56;
    cu.uSteam.value = strato ? 0 : 1;

    this.magmaLight.intensity = 30 + 120 * st.ch;
    this.ventLight.position.set(0, this.crater + 3, 0);
    this.ventLight.intensity = (strato ? st.erupt : st.fountain) * (300 + 120 * Math.sin(t * 13) ** 2) + st.flow * 60 * (1 - U.uCool.value);
    this.hemi.intensity = 1.15 - 0.45 * U.uAsh.value;
    this.sky.material.uniforms.uFlash.value = 0;

    // ---- bubbles ----
    const bubVis = T >= 18 ? 1 : 0.2;
    for (let i = 0; i < this.bd.length; i++) {
      const b = this.bd[i];
      b.y += b.v * dt * (b.inCh ? 1 : 1 + st.P / 10);
      if (b.inCh) {
        b.x += Math.sin(t + b.seed) * dt * 0.4;
        if (b.y > CH.y + CH.ry * 0.9) this.bd[i] = this._newBubble(false);
      } else if (b.y > Math.min(st.level, this.crater)) {
        this.bd[i] = this._newBubble(false);
      }
      const c = this.bd[i];
      const depthF = clamp01((c.y - CH.y) / (this.crater - CH.y));
      const size = c.s * (1 + depthF * 2.5) * (0.6 + 0.4 * bubVis);
      const x = c.inCh ? c.x : 0.35 * Math.sin(c.y * 0.35) + Math.sin(c.seed + t * 3) * 0.25;
      const vis = c.inCh ? clamp01((st.ch - 0.4) * 2) : (c.y < st.level ? 1 : 0);
      this.bubbles.set(i, x, c.y, 0.25, size, 1.0, 0.92, 0.7, 0.7 * vis * bubVis);
    }
    this.bubbles.commit();

    // ---- bombs / lava fountain ----
    const rate = strato ? st.erupt * 30 : st.fountain * 90;
    let spawn = rate * dt;
    for (const b of this.bmb) {
      if (b.life <= 0 && spawn > Math.random()) {
        spawn -= 1;
        const a = rand(0, Math.PI * 2);
        const sp = strato ? rand(4, 10) : rand(0.6, 2.5);
        b.x = rand(-0.6, 0.6); b.z = rand(-0.6, 0.6) - 0.5; b.y = this.crater + 0.5;
        b.vx = Math.cos(a) * sp; b.vz = -Math.abs(Math.sin(a)) * sp; b.vy = strato ? rand(14, 24) : rand(8, 15);
        b.life = 6;
      }
      if (b.life > 0) {
        b.life -= dt;
        b.vy -= 9.8 * dt;
        b.x += b.vx * dt; b.y += b.vy * dt; b.z += b.vz * dt;
        const gh = this.height(b.x, b.z);
        if (b.y < gh) b.life = 0;
      }
    }
    for (let i = 0; i < this.bmb.length; i++) {
      const b = this.bmb[i];
      const on = b.life > 0;
      this.bombs.set(i, b.x || 0, on ? b.y : -99, b.z || 0, strato ? 1.1 : 0.9, 1.0, 0.5, 0.15, on ? 1 : 0);
    }
    this.bombs.commit();

    // ---- pyroclastic density currents ----
    const pyroOn = strato ? smooth(62, 64, T) * (1 - smooth(74, 78, T)) : 0;
    let pSpawn = pyroOn * 90 * dt;
    for (const d of this.pd) {
      if (d.life <= 0 && pSpawn > Math.random()) {
        pSpawn -= 1;
        const lobe = Math.floor(Math.random() * 3);
        d.th = [0.35, 1.5, 2.7][lobe] + rand(-0.25, 0.25);
        d.r = rand(1.5, 3.5);
        d.v = rand(7, 11);
        d.lift = rand(0.3, 2.2);
        d.life = rand(3, 4.5);
        d.max = d.life;
      }
      if (d.life > 0) {
        d.life -= dt;
        const slope = clamp01(1 - d.r / this.K.R);
        d.v = Math.max(1.5, d.v - dt * (1.5 - slope));
        d.r += d.v * dt;
        d.th += Math.sin(d.r * 0.3) * dt * 0.1;
      }
    }
    for (let i = 0; i < this.pd.length; i++) {
      const d = this.pd[i];
      if (d.life > 0) {
        const x = d.r * Math.cos(d.th), z = -d.r * Math.sin(d.th);
        const age = 1 - d.life / d.max;
        const y = this.height(x, z) + d.lift * (0.6 + age * 2.5);
        const c = 0.26 + age * 0.14;
        this.pyro.set(i, x, y, z, 3 + age * 7, c * 1.05, c * 0.95, c * 0.85, 0.8 * Math.min(1, d.life * 1.5), i);
      } else this.pyro.set(i, 0, -99, 0, 0, 0, 0, 0, 0);
    }
    this.pyro.commit();

    // ---- ash fall under umbrella ----
    const ashOn = strato ? smooth(40, 46, T) * (1 - smooth(74, 78, T)) : 0;
    for (let i = 0; i < this.af.length; i++) {
      const a = this.af[i];
      a.y -= a.v * dt;
      a.x += dt * 1.5;
      if (a.y < this.height(a.x, a.z)) { a.y = rand(40, 54); a.x = rand(0, 50); a.z = rand(-35, 5); }
      this.ashfall.set(i, a.x, a.y, a.z, 0.6, 0.35, 0.33, 0.32, 0.55 * ashOn);
    }
    this.ashfall.commit();

    // ---- volcanic lightning ----
    this.boltT -= dt;
    if (strato && st.erupt > 0.6 && this.boltT <= 0 && Math.random() < dt * 1.2) {
      this.boltT = 0.25;
      let p = new THREE.Vector3(rand(-3, 6), rand(24, 40), rand(-3, 3));
      for (let k = 0; k < 60; k++) {
        const q = p.clone().add(new THREE.Vector3(rand(-1.2, 1.2), rand(-1.4, 0.3), rand(-0.8, 0.8)));
        this.boltPos.set([p.x, p.y, p.z, q.x, q.y, q.z], k * 6);
        p = k % 15 === 14 ? new THREE.Vector3(rand(-3, 6), rand(24, 40), rand(-3, 3)) : q;
      }
      this.boltGeo.attributes.position.needsUpdate = true;
    }
    this.bolt.material.opacity = this.boltT > 0 ? (Math.sin(this.boltT * 60) > 0 ? 1 : 0.3) : 0;
    this.column.uniforms.uGlow.value = this.boltT > 0 ? 1.5 : 0;
    this.column.uniforms.uGlowPos.value.set(2, 32, 0);
    this.column.uniforms.uGlowRad.value = 10;
  }

  drawChart(ctx, w, h) {
    const f = frame(ctx, w, h, {
      x: [0, T_END], y: [0, 30], xTicks: [], yTicks: [0, 10, 20, 30], yFmt: (v) => `${v}`,
      pad: { l: 26, r: 32, t: 10, b: 14 },
    });
    const { X, Y } = f;
    const strato = this.kind === 'strato';
    // stage bands
    for (let i = 0; i < T_STAGE.length; i++) {
      const a = X(T_STAGE[i]);
      polyline(ctx, [[a, f.y1], [a, f.y0]], 'rgba(150,180,230,0.15)', 1);
      label(ctx, `${i + 1}`, a + 3, f.y0 - 6, C.dim);
    }
    // threshold
    polyline(ctx, [[f.x0, Y(20)], [f.x1, Y(20)]], 'rgba(255,120,110,0.6)', 1, [4, 3]);
    label(ctx, '围岩强度', f.x1 - 2, Y(20) - 7, C.red, 'right');
    const pp = [], cp = [];
    for (let T = 0; T <= this.T; T += 0.5) {
      const s = this._state(T);
      pp.push([X(T), Y(s.P)]);
      cp.push([X(T), Y(strato ? (s.erupt > 0.01 ? s.colH * 0.5 : 0) : s.fountain * 3)]);
    }
    polyline(ctx, pp, C.orange, 2);
    polyline(ctx, cp, C.cyan, 2);
    label(ctx, 'MPa', f.x0 + 3, f.y1 + 4, C.orange);
    label(ctx, '— 超压', f.x0 + 30, f.y1 + 4, C.orange);
    label(ctx, strato ? '— 喷发柱 km' : '— 喷泉高度 ×100m', f.x0 + 80, f.y1 + 4, C.cyan);
    for (const v of [10, 20, 30]) label(ctx, `${v}`, f.x1 + 4, Y(v), C.cyan, 'left');
  }

  getStatus() {
    const s = this.st;
    if (!s) return null;
    const strato = this.kind === 'strato';
    if (this.T < 32) return { label: '岩浆房超压', progress: s.P / 22, text: `${s.P.toFixed(1)} MPa · 岩浆房充填 ${Math.round(s.ch * 100)} %` };
    return {
      label: strato ? '喷发柱高度' : '熔岩流前锋',
      progress: strato ? s.colH / 56 : s.flow,
      text: strato ? `≈ ${(s.colH * 0.5).toFixed(0)} km · VEI 5 普林尼式` : `≈ ${(s.flow * 11).toFixed(1)} km · 夏威夷式`,
    };
  }
}
