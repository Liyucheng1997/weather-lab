import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, rand, clamp01 } from '../utils.js';
import { VolumeCloud } from '../lib/volume.js';
import { frame, polyline, label, C } from '../lib/chart.js';

/* 水平 1 单位 ≈ 3 km，垂直夸大约 10 倍 */
const RM = 10;           // 最大风速半径(眼墙)
const KM = 3;            // km / 单位
const TRACER_N = 18;
const EVAP_N = 380;

const TYPHOON_GLSL = /* glsl */ `
  uniform float uRot, uBand, uEye, uCut, uInt;
  float wallR(float y) { return ${RM.toFixed(1)} + max(y - 2.0, 0.0) * 0.26; }   // 体育场效应：眼墙上宽下窄
  float density(vec3 p) {
    float r = length(p.xz);
    if (r > 92.0) return 0.0;
    float th = atan(-p.z, p.x);
    // 旋转坐标系中的采样点（逆时针气旋式旋转）
    float thr = th - uRot;
    vec3 q = vec3(r * cos(thr), p.y, r * sin(thr));
    float y = p.y;
    float rw = wallR(y);
    float d = 0.0;

    // ---- 眼墙：深厚对流环 ----
    float wall = exp(-pow((r - rw - 1.2) / 3.4, 2.0)) * smoothstep(1.5, 4.0, y) * (1.0 - smoothstep(25.0, 29.0, y));
    d += wall * 2.6 * uInt;

    // ---- 中心密闭云区 (CDO)：眼墙外的高层云盾 ----
    float cdoTop = 29.5 - r * 0.06;
    float cdo = smoothstep(rw - 0.5, rw + 2.0, r) * (1.0 - smoothstep(26.0, 42.0, r))
              * smoothstep(15.0, 20.0, y) * (1.0 - smoothstep(cdoTop - 2.5, cdoTop, y));
    d += cdo * 1.4 * uInt;

    // ---- 台风眼：强度越强越清空；弱时被云填满 ----
    float eyeFill = (1.0 - uEye) * (1.0 - smoothstep(rw - 3.0, rw, r)) * smoothstep(3.0, 6.0, y) * (1.0 - smoothstep(22.0, 27.0, y));
    d += eyeFill * 1.5;
    // 眼底低层层积云
    d += (1.0 - smoothstep(rw - 4.0, rw - 1.0, r)) * exp(-pow((y - 3.0) / 1.0, 2.0)) * 0.6;

    // ---- 螺旋雨带：对数螺线 θ + ln(r)/b = const ----
    float phi = th + log(max(r, 1.0) / ${RM.toFixed(1)}) * 1.55 - uBand;
    float arms = 0.5 + 0.5 * cos(phi * 3.0);
    float band = pow(arms, 7.0) * smoothstep(rw + 1.0, rw + 6.0, r) * (1.0 - smoothstep(60.0, 88.0, r));
    float bandTop = 5.0 + 13.0 * exp(-(r - 12.0) / 35.0);
    band *= smoothstep(2.0, 4.0, y) * (1.0 - smoothstep(bandTop - 3.0, bandTop, y));
    // 主雨带更宽
    float prim = pow(0.5 + 0.5 * cos(phi - 0.8), 12.0);
    d += band * (1.5 + prim * 1.2) * mix(0.4, 1.0, uInt);

    // ---- 高空外流卷云：顺时针(反气旋)向外辐散的丝缕 ----
    float psi = th - log(max(r, 1.0) / 20.0) * 2.2 + uBand * 0.3;
    float streak = 0.55 + 0.45 * cos(psi * 7.0);
    float outflow = smoothstep(24.0, 27.0, y) * (1.0 - smoothstep(30.0, 32.5, y))
                  * smoothstep(rw, rw + 10.0, r) * (1.0 - smoothstep(55.0, 90.0, r));
    d += outflow * streak * streak * 0.22 * uInt * (1.0 - smoothstep(35.0, 70.0, r));

    // ---- 零散的低层积云 ----
    d += smoothstep(3.0, 3.8, y) * (1.0 - smoothstep(5.5, 7.0, y)) * smoothstep(18.0, 30.0, r) * (1.0 - smoothstep(60.0, 85.0, r)) * 0.12;

    if (d < 0.02) return 0.0;
    // 噪声：大形团块 + 高频侵蚀
    float n = shapeNoise(q * 0.035 + vec3(0.0, -uTime * 0.01, 0.0));
    float dn = detailNoise(q * 0.12 + vec3(uTime * 0.01, -uTime * 0.03, 0.0));
    float cirrus = nz(vec3(q.x * 0.02, y * 0.2, q.z * 0.02)).a;
    float hi = smoothstep(23.0, 27.0, y);
    float m = mix(n, cirrus, hi * 0.7);
    d = d * saturate(remap(m, 0.3, 0.8, 0.0, 1.3)) - dn * 0.4;
    return clamp(d, 0.0, 3.0);
  }
`;

const TYPHOON_CLIP = /* glsl */ `
  vec2 clipRay(vec3 ro, vec3 rd, vec2 t) {
    // 剖面模式：只保留 z <= 0 的半边，射线精确从切面开始
    if (uCut > 0.5) {
      if (abs(rd.z) < 1e-5) return ro.z > 0.0 ? vec2(1.0, 0.0) : t;
      float tp = -ro.z / rd.z;
      if (rd.z < 0.0) t.x = max(t.x, tp); else t.y = min(t.y, tp);
    }
    // 圆柱 r < 92 以外没有云
    float a = dot(rd.xz, rd.xz), b = dot(ro.xz, rd.xz), c = dot(ro.xz, ro.xz) - 92.0 * 92.0;
    float disc = b * b - a * c;
    if (disc < 0.0 || a < 1e-6) return a < 1e-6 ? t : vec2(1.0, 0.0);
    float sq = sqrt(disc);
    t.x = max(t.x, (-b - sq) / a);
    t.y = min(t.y, (-b + sq) / a);
    return t;
  }
`;

export default class TyphoonScene extends SceneBase {
  static bloom = { strength: 0.35, radius: 0.6, threshold: 0.85 };
  static info = {
    title: '台风',
    subtitle: '热带气旋 · 以暖海为燃料的"大气热机"',
    note: '"台风""飓风""气旋"是同一种天气系统在不同海域的名字。赤道附近科里奥利力几乎为零，所以台风一般生成在南北纬 5° 以外。登陆后失去暖海水供能、摩擦增大，台风会迅速减弱。',
  };
  static chart = { title: '径向廓线：风速 与 气压 (Holland 模型)', h: 170 };
  static stages = [
    {
      title: '暖洋面 · 蒸发供能',
      text: '海面温度 ≥ 26.5 ℃、暖水层深厚的热带洋面持续蒸发，把巨量水汽送进大气。水汽上升凝结时释放潜热——这正是台风的燃料。成熟台风每天释放的潜热，相当于全球发电量的数百倍。',
      cam: [70, 14, 92], target: [0, 6, 0], dur: 12,
    },
    {
      title: '低压辐合 · 科里奥利力偏转',
      text: '潜热加热使中心气压下降，四周空气向低压中心辐合。地球自转产生的科里奥利力使北半球运动的空气向右偏转，于是气流并不直奔中心，而是逆时针旋转着卷入，组织成螺旋雨带。',
      cam: [8, 150, 40], target: [0, 0, 0], dur: 13,
    },
    {
      title: '眼墙 · 最强的对流',
      text: '旋入的暖湿空气在距中心数十公里处剧烈上升，形成一圈高耸的积雨云墙——眼墙。这里凝结放热最集中、降雨最猛烈。眼墙向外倾斜(上宽下窄)，像体育场的看台，称为"体育场效应"。',
      cam: [34, 24, 62], target: [0, 13, 0], dur: 13,
    },
    {
      title: '角动量守恒 · 眼墙风速最大',
      text: '空气向内旋入时，绕中心的角动量近似守恒(r·v ≈ 常数)——像花样滑冰收拢手臂一样，越靠近中心转得越快。离心力和气压梯度力在眼墙处达到平衡，最大风速出现在眼墙，再往里风速骤降。',
      cam: [0, 120, 95], target: [0, 0, 0], dur: 13,
    },
    {
      title: '高空外流 · 台风眼下沉',
      text: '空气升到对流层顶(约 15 km)后向外辐散，受科里奥利力作用顺时针流出，形成卷云盖。一小部分空气在中心缓慢下沉、绝热增温，抑制成云——于是出现直径 20–60 km、风平浪静甚至能看见蓝天的台风眼。',
      cam: [-6, 30, 88], target: [0, 14, 0], dur: 14,
    },
  ];

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 50;
    this.camera.position.set(40, 110, 100);
    this.targetPos.set(0, 4, 0);
    this.controlCfg = { minDistance: 25, maxDistance: 300, maxPolarAngle: Math.PI * 0.49 };

    s.add(makeSky(0x5d86bf, 0xc6d6e6, { exponent: 0.7 }));
    s.fog = new THREE.Fog(0xb8c8d8, 260, 700);
    s.add(new THREE.HemisphereLight(0xd8e4f2, 0x1d3348, 1.0));
    const sunPos = new THREE.Vector3(60, 110, 30);
    const sun = new THREE.DirectionalLight(0xfff4e0, 1.3);
    sun.position.copy(sunPos);
    s.add(sun);

    // ---- ocean ----
    this.oceanMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uRot: { value: 0 }, uWind: { value: 0.3 },
        uSun: { value: sunPos.clone().normalize() },
      },
      vertexShader: `
        varying vec3 vW;
        void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `
        uniform float uTime, uRot, uWind;
        uniform vec3 uSun;
        varying vec3 vW;
        float wave(vec2 p, vec2 d, float f, float s) { return sin(dot(p, d) * f + uTime * s); }
        void main() {
          vec2 p = vW.xz;
          float r = length(p);
          float th = atan(-p.y, p.x);
          // 风浪法线：多方向正弦 + 绕中心的风生浪
          vec2 tang = vec2(-sin(th), -cos(th));
          float ws = clamp(uWind * 18.0 / max(r, 8.0), 0.0, 1.2);
          // 按像素覆盖面积衰减高频波，避免远处摩尔纹
          float fw = length(fwidth(p));
          vec2 g = vec2(0.0);
          g += vec2(0.8, 0.3) * cos(dot(p, vec2(0.8, 0.3)) * 0.9 + uTime * 1.3) * 0.25 * (1.0 - smoothstep(0.8, 2.5, fw * 0.9));
          g += vec2(-0.4, 0.9) * cos(dot(p, vec2(-0.4, 0.9)) * 1.4 + uTime * 1.7) * 0.18 * (1.0 - smoothstep(0.8, 2.5, fw * 1.4));
          g += vec2(0.2, -1.0) * cos(dot(p, vec2(0.2, -1.0)) * 2.3 + uTime * 2.2) * 0.1 * (1.0 - smoothstep(0.8, 2.5, fw * 2.3));
          g += vec2(0.0, 0.0) * ws;
          vec3 n = normalize(vec3(-g.x * 0.35, 1.0, -g.y * 0.35));
          vec3 v = normalize(cameraPosition - vW);
          float fres = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
          vec3 deep = vec3(0.01, 0.06, 0.11), sky = vec3(0.45, 0.55, 0.66);
          vec3 col = mix(deep, sky, fres * 0.8);
          vec3 h = normalize(uSun + v);
          col += vec3(1.0, 0.95, 0.85) * pow(max(dot(n, h), 0.0), 180.0) * 1.6;
          // 风卷起的白浪条纹
          float streak = sin(th * 11.0 + r * 0.5 - uRot * 5.0) * 0.5 + 0.5;
          float foam = smoothstep(0.7, 1.0, streak) * smoothstep(${(RM + 1).toFixed(1)}, ${(RM + 6).toFixed(1)}, r) * exp(-pow((r - 22.0) / 20.0, 2.0)) * uWind;
          col += vec3(0.7, 0.75, 0.8) * foam * 0.18;
          // 云影
          col *= 1.0 - 0.45 * exp(-r * r / 2600.0) * smoothstep(${(RM - 3).toFixed(1)}, ${(RM + 2).toFixed(1)}, r);
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const ocean = new THREE.Mesh(new THREE.PlaneGeometry(1400, 1400), this.oceanMat);
    ocean.rotation.x = -Math.PI / 2;
    s.add(ocean);

    // ---- volumetric typhoon ----
    this.cloud = new VolumeCloud({
      min: [-94, 1.5, -94], max: [94, 33, 94],
      density: TYPHOON_GLSL, clip: TYPHOON_CLIP,
      uniforms: {
        uRot: { value: 0 }, uBand: { value: 0 }, uEye: { value: 0 }, uCut: { value: 0 }, uInt: { value: 0.4 },
      },
      sunDir: sunPos.toArray(), sunIntensity: 1.5,
      ambTop: 0xb4c8e0, ambBottom: 0x3a4655,
      sigma: 0.8, lightStep: 0.9, steps: 84, lightSteps: 5, minStep: 0.4,
    });
    s.add(this.cloud.mesh);

    // ---- 蒸发：海面水汽上升 ----
    this.evap = this.addPoints(EVAP_N, softTexture(), { blending: THREE.AdditiveBlending });
    this.evd = [];
    for (let i = 0; i < EVAP_N; i++) this.evd.push(this._newEvap(true));

    // ---- secondary circulation tracers ----
    this.tracers = this.addPoints(TRACER_N, softTexture(), { blending: THREE.AdditiveBlending, depthTest: false });
    this.tracers.points.renderOrder = 30;
    this.td = [];
    for (let i = 0; i < TRACER_N; i++) {
      this.td.push({ phase: Math.floor(Math.random() * 4), p: Math.random(), th: rand(0, Math.PI * 2), trail: [] });
    }
    // tracer trails
    this.trailN = 22;
    this.trailGeo = new THREE.BufferGeometry();
    this.trailPos = new Float32Array(TRACER_N * this.trailN * 2 * 3);
    this.trailCol = new Float32Array(TRACER_N * this.trailN * 2 * 3);
    this.trailGeo.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3));
    this.trailGeo.setAttribute('color', new THREE.BufferAttribute(this.trailCol, 3));
    const trail = new THREE.LineSegments(this.trailGeo, new THREE.LineBasicMaterial({
      vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
    }));
    trail.frustumCulled = false;
    trail.renderOrder = 29;
    s.add(trail);

    // ---- cut-plane circulation arrows ----
    this.cutGroup = new THREE.Group();
    s.add(this.cutGroup);
    this._buildCutArrows();

    this.rot = 0;
    this.band = 0;
    this.vmax = 18;
    this.cut = false;
    this.userCut = null;

    this.addLabel('海温 ≥ 26.5 ℃ · 蒸发 → 水汽', 24, 8, 26, { worldH: 3, stages: [0] });
    this.addLabel('科里奥利力：北半球向右偏 → 逆时针旋入', 0, 10, 72, { worldH: 5, stages: [1] });
    this.addLabel('螺旋雨带', 60, 16, -40, { worldH: 4.6, stages: [1, 3] });
    this.addLabel('眼墙 —— 风雨最强', 24, 32, -12, { worldH: 4.2, stages: [2, 3] });
    this.addLabel('台风眼', 0, 36, 0, { worldH: 4.6, stages: [3, 4] });
    this.addLabel('高空外流 (顺时针辐散)', -56, 36, -20, { worldH: 4.4, stages: [4] });
    this.addLabel('眼内下沉增温 · 晴空', 0, 18, 2, { worldH: 3.6, stages: [4] });
  }

  _buildCutArrows() {
    const mk = (pts, color) => {
      const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], 0.3)));
      const tube = new THREE.Mesh(
        new THREE.TubeGeometry(curve, 48, 0.45, 8, false),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false }),
      );
      tube.renderOrder = 28;
      const end = curve.getPoint(1), dir = curve.getTangent(1);
      const head = new THREE.Mesh(
        new THREE.ConeGeometry(1.3, 3, 12),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9, depthTest: false }),
      );
      head.renderOrder = 28;
      head.position.copy(end);
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      this.cutGroup.add(tube, head);
    };
    for (const sgn of [1, -1]) {
      mk([[sgn * 62, 2.5], [sgn * 35, 2.5], [sgn * 16, 3]], 0xffa860);           // 低层入流
      mk([[sgn * 12, 4], [sgn * 13.5, 12], [sgn * 16, 22]], 0xffffff);              // 眼墙上升
      mk([[sgn * 19, 28], [sgn * 40, 30], [sgn * 70, 30]], 0x8fd0ff);               // 高空外流
      mk([[sgn * 4, 26], [sgn * 4.5, 16], [sgn * 5, 6]], 0xff9a9a);                  // 眼内下沉
    }
  }

  _newEvap(scatter) {
    const a = rand(0, Math.PI * 2), r = rand(14, 80);
    return { a, r, y: scatter ? rand(0.2, 6) : 0.2, v: rand(0.6, 1.2) };
  }

  reset() {
    this.t = 0;
    this.vmax = 18;
    this.rot = 0;
  }

  onStage(i) {
    this.cut = this.userCut ?? (i === 2 || i === 4);
  }

  getControls() {
    return [
      {
        label: '剖面',
        value: this.cut,
        options: [{ value: false, label: '完整' }, { value: true, label: '切开看内部' }],
        set: (v) => { this.cut = v; this.userCut = v; },
      },
      {
        label: '强度',
        value: this.vmax < 30 ? 'weak' : 'strong',
        options: [{ value: 'weak', label: '热带风暴' }, { value: 'strong', label: '超强台风' }],
        set: (v) => { this.t = v === 'weak' ? 0 : 200; },
      },
    ];
  }

  /** Holland (1980) 梯度风廓线, r 单位 km */
  _profile(rkm) {
    const pc = this._pc(), dp = 1010 - pc;
    const Rm = RM * KM, B = 1.6, rho = 1.15, f = 5e-5;
    const x = Math.pow(Rm / Math.max(rkm, 0.5), B);
    const v = Math.sqrt((B / rho) * x * dp * 100 * Math.exp(-x) + Math.pow((rkm * 1000 * f) / 2, 2)) - (rkm * 1000 * f) / 2;
    const p = pc + dp * Math.exp(-x);
    return { v, p };
  }

  _pc() { return 1010 - (this.vmax / 6.7) ** 2; }

  update(dt) {
    super.update(dt);
    const t = this.t;

    // 增强：18 → ~58 m/s
    this.vmax = 18 + 40 * (1 - Math.exp(-t / 30)) + 1.5 * Math.sin(t * 0.12);
    const wind = this.vmax / 58;

    this.rot += dt * 0.07 * (0.4 + wind);
    this.band += dt * 0.05 * (0.4 + wind);
    const u = this.cloud.uniforms;
    u.uTime.value = t;
    u.uRot.value = this.rot;
    u.uBand.value = this.band;
    u.uInt.value = 0.45 + 0.55 * wind;
    u.uEye.value = clamp01((this.vmax - 28) / 18);
    u.uCut.value = this.cut ? 1 : 0;
    this.cutGroup.visible = this.cut;

    this.oceanMat.uniforms.uTime.value = t;
    this.oceanMat.uniforms.uRot.value = this.rot;
    this.oceanMat.uniforms.uWind.value = wind;

    // ---- evaporation ----
    const evapVis = this.stage === 0 ? 1 : 0.35;
    for (let i = 0; i < EVAP_N; i++) {
      const p = this.evd[i];
      p.y += p.v * dt * 1.5;
      p.a += dt * (this.vmax / Math.max(p.r, RM)) * 0.03;
      p.r -= dt * 0.8;
      if (p.y > 7 || p.r < RM) this.evd[i] = this._newEvap(false);
      const a = Math.sin((p.y / 7) * Math.PI) * 0.12 * evapVis;
      this.evap.set(i, p.r * Math.cos(p.a), p.y, -p.r * Math.sin(p.a), 2.4, 0.75, 0.88, 1.0, a);
    }
    this.evap.commit();

    // ---- secondary circulation tracers ----
    const cIn = [1.0, 0.62, 0.35], cUp = [1.0, 1.0, 1.0], cOut = [0.55, 0.82, 1.0], cDn = [1.0, 0.6, 0.6];
    const cut = this.cut;
    const spin = (r) => (cut ? 0 : (this.vmax / Math.max(r, RM)) * 0.05 * dt * 6);
    for (let i = 0; i < TRACER_N; i++) {
      const p = this.td[i];
      let r, y, col;
      if (p.phase === 0) {          // 沿海面旋入
        p.p += dt * 0.12 * (0.5 + wind);
        r = 64 - 51 * p.p; y = 2.2;
        col = cIn;
        if (p.p >= 1) { p.phase = 1; p.p = 0; }
      } else if (p.phase === 1) {   // 眼墙内上升
        p.p += dt * 0.35;
        y = 2.2 + 25 * p.p; r = RM + 1 + (y - 2) * 0.26;
        col = cIn.map((c, k) => c + (cUp[k] - c) * p.p);
        if (p.p >= 1) { p.phase = 2; p.p = 0; }
      } else if (p.phase === 2) {   // 高空外流 (角动量守恒 → 转速减慢)
        p.p += dt * 0.22;
        r = 18 + 50 * p.p; y = 28.5;
        col = cOut;
        if (p.p >= 1) {
          p.phase = Math.random() < 0.2 ? 3 : 0; p.p = 0;
          if (p.phase === 0) p.th = rand(0, Math.PI * 2);
        }
      } else {                      // 少量在眼内下沉
        p.p += dt * 0.25;
        r = 4.5; y = 27 - 23 * p.p;
        col = cDn;
        if (p.p >= 1) { p.phase = 0; p.p = 0; }
      }
      if (cut) {
        p.th = p.th % (Math.PI * 2);
        p.th = Math.cos(p.th) > 0 ? 0 : Math.PI;   // 落在剖面上
      } else if (p.phase === 2) {
        p.th -= (18 * 10 / (r * r)) * dt * 1.2;     // 高空：反气旋(顺时针)流出
      } else {
        p.th += spin(r);
      }
      const x = r * Math.cos(p.th), z = cut ? 0.6 : -r * Math.sin(p.th);
      const fadeEnd = p.p > 0.9 ? (1 - p.p) * 10 : 1;
      const vis = this.stage >= 1 ? 1 : 0.3;
      this.tracers.set(i, x, y, z, 2.2, col[0], col[1], col[2], 0.95 * fadeEnd * vis);
      // trail
      p.trail.unshift([x, y, z]);
      if (p.trail.length > this.trailN + 1) p.trail.pop();
      for (let k = 0; k < this.trailN; k++) {
        const o = (i * this.trailN + k) * 6;
        const a = p.trail[k], b = p.trail[k + 1];
        const ok = a && b && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 6;
        const fade = ok ? (1 - k / this.trailN) * 0.8 * vis : 0;
        for (let j = 0; j < 2; j++) {
          const q = j ? b : a;
          this.trailPos[o + j * 3] = q ? q[0] : 0;
          this.trailPos[o + j * 3 + 1] = q ? q[1] : -50;
          this.trailPos[o + j * 3 + 2] = q ? q[2] : 0;
          this.trailCol[o + j * 3] = col[0] * fade;
          this.trailCol[o + j * 3 + 1] = col[1] * fade;
          this.trailCol[o + j * 3 + 2] = col[2] * fade;
        }
      }
    }
    this.tracers.commit();
    this.trailGeo.attributes.position.needsUpdate = true;
    this.trailGeo.attributes.color.needsUpdate = true;
  }

  drawChart(ctx, w, h) {
    const f = frame(ctx, w, h, {
      x: [0, 270], y: [0, 70],
      xTicks: [0, 50, 100, 150, 200, 250], yTicks: [0, 20, 40, 60],
      xFmt: (v) => `${v}`, yFmt: (v) => `${v}`, xLabel: '距中心 km', pad: { l: 28, r: 34, b: 18 },
    });
    const { X, Y } = f;
    const pc = this._pc();
    const P = (p) => f.y0 - ((p - 900) / (1015 - 900)) * (f.y0 - f.y1);
    // eyewall band
    const rw0 = (RM - 2) * KM, rw1 = (RM + 3) * KM;
    ctx.fillStyle = 'rgba(255,255,255,0.07)';
    ctx.fillRect(X(rw0), f.y1, X(rw1) - X(rw0), f.y0 - f.y1);
    label(ctx, '眼墙', X((rw0 + rw1) / 2), f.y1 + 6, C.white, 'center');
    label(ctx, '眼', X(8), f.y1 + 20, C.dim, 'center');
    const vp = [], pp = [];
    for (let r = 1; r <= 270; r += 2) {
      const q = this._profile(r);
      vp.push([X(r), Y(q.v)]);
      pp.push([X(r), P(q.p)]);
    }
    polyline(ctx, pp, C.blue, 1.8, [4, 3]);
    polyline(ctx, vp, C.orange, 2.2);
    // right axis (hPa)
    ctx.font = '10px sans-serif';
    for (const p of [920, 960, 1000]) label(ctx, `${p}`, f.x1 + 4, P(p), C.blue, 'left');
    label(ctx, 'hPa', f.x1 + 4, f.y1 + 4, C.blue, 'left');
    label(ctx, 'm/s', f.x0 + 4, f.y1 + 4, C.orange, 'left');
    label(ctx, '— 风速', X(150), Y(62), C.orange);
    label(ctx, '┅ 气压', X(150), Y(52), C.blue);
    label(ctx, `中心 ${pc.toFixed(0)} hPa`, X(150), Y(42), C.text);
  }

  getStatus() {
    const v = this.vmax;
    let grade = '热带风暴';
    if (v >= 51) grade = '超强台风';
    else if (v >= 41.5) grade = '强台风';
    else if (v >= 32.7) grade = '台风';
    else if (v >= 24.5) grade = '强热带风暴';
    return {
      label: '最大风速',
      progress: clamp01(v / 60),
      text: `${v.toFixed(0)} m/s · ${this._pc().toFixed(0)} hPa · ${grade}`,
    };
  }
}
