import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import {
  makeSky, rand, clamp01, makeDynLabel, farmlandTexture, makeGround, makeTrees,
} from '../utils.js';
import { VolumeCloud } from '../lib/volume.js';
import { frame, polyline, label, C } from '../lib/chart.js';

/* 剖面：西(左) → 东(右)，锋面系统整体向东移动；垂直方向夸大约 20 倍 */
const XCF = -22;            // 冷锋地面位置(相对坐标)
const XWF = 16;             // 暖锋地面位置
const ZH = 30;              // 纵深半宽
const TOWN_X = 30;          // 小镇(世界坐标)
const RAIN_N = 900;

const coldH = (X) => (X < XCF ? 13 * (1 - Math.exp(-(XCF - X) / 7)) : 0);     // 冷锋后冷空气厚度
const warmH = (X) => (X > XWF ? Math.min((X - XWF) * 0.27, 17) : 0);           // 暖锋前冷空气厚度

/* 地面气象要素(相对坐标) */
const sfcT = (X) => {
  const a = 8 + 12 * (1 / (1 + Math.exp(-(X - XCF) * 0.9)));     // 冷锋两侧
  const b = -8 * (1 / (1 + Math.exp(-(X - XWF) * 0.35)));          // 暖锋前较凉
  return a + b;
};
const sfcP = (X) => 1003 + 0.004 * (X - XCF) ** 2 * (X < XCF ? 2.2 : 1) - 3 * Math.exp(-((X - XCF) ** 2) / 20) + (X > XWF ? (X - XWF) * 0.12 : 0);
const sfcWx = (X) => {
  if (X < XCF - 8) return { wind: '西北风 · 转晴', sky: '冷锋后 · 冷空气 · 晴朗干冷' };
  if (X < XCF + 7) return { wind: '风向突变 · 阵风', sky: '冷锋过境 · 雷阵雨 · 骤降温' };
  if (X < XWF) return { wind: '西南风', sky: '暖区 · 温暖潮湿 · 多云' };
  if (X < XWF + 22) return { wind: '东南风', sky: '暖锋前 · 雨层云 · 连续性降雨' };
  if (X < XWF + 45) return { wind: '东南风', sky: '高层云 · 天色转阴' };
  if (X < XWF + 75) return { wind: '东风', sky: '卷云/卷层云 · 可见日晕' };
  return { wind: '偏东风', sky: '晴 · 远处出现卷云' };
};

const FRONT_GLSL = /* glsl */ `
  uniform float uX0;
  float density(vec3 p) {
    float X = p.x - uX0, y = p.y, z = p.z;
    float d = 0.0;
    // ---- 冷锋：锋前被迫猛烈抬升 → 积雨云飑线 + 向前伸展的砧状云 ----
    float cx = X - (${XCF.toFixed(1)} + 3.5 + y * 0.05);
    float cellZ = 0.55 + 0.45 * sin(z * 0.23 + 1.3) * sin(z * 0.11 - 0.4);
    float tower = exp(-cx * cx / (14.0 + y * 0.6)) * smoothstep(2.5, 4.5, y) * (1.0 - smoothstep(26.0 + cellZ * 6.0, 33.0 + cellZ * 3.0, y));
    float anvil = smoothstep(27.0, 30.0, y) * (1.0 - smoothstep(32.0, 35.0, y))
                * smoothstep(${(XCF - 1).toFixed(1)}, ${(XCF + 3).toFixed(1)}, X) * (1.0 - smoothstep(${(XCF + 16).toFixed(1)}, ${(XCF + 30).toFixed(1)}, X));
    d += tower * (1.6 + 1.2 * cellZ) + anvil * 0.8;
    // 冷锋后：零散淡积云
    d += smoothstep(${(XCF - 8).toFixed(1)}, ${(XCF - 16).toFixed(1)}, X) * smoothstep(15.0, 16.0, y) * (1.0 - smoothstep(17.5, 19.5, y)) * 0.35;
    // ---- 暖锋：暖空气沿冷空气楔缓慢爬升 → 层状云系 ----
    float dx = X - ${XWF.toFixed(1)};
    if (dx > -4.0) {
      float yf = clamp(dx * 0.27, 0.0, 17.0) + 1.2;
      float thick = mix(13.0, 1.8, smoothstep(0.0, 48.0, dx));
      float lay = smoothstep(yf, yf + 1.2, y) * (1.0 - smoothstep(yf + thick - 1.5, yf + thick, y));
      float dens = mix(1.5, 0.35, smoothstep(8.0, 45.0, dx)) * (1.0 - smoothstep(48.0, 58.0, dx));
      d += lay * dens * smoothstep(-4.0, 0.0, dx);
      // 最前方的卷云 / 卷层云
      float ci = smoothstep(24.0, 25.5, y) * (1.0 - smoothstep(27.0, 29.0, y)) * smoothstep(30.0, 42.0, dx) * (1.0 - smoothstep(68.0, 82.0, dx));
      d += ci * 0.3;
    }
    // ---- 暖区：层积云 ----
    d += smoothstep(${(XCF + 8).toFixed(1)}, ${(XCF + 12).toFixed(1)}, X) * smoothstep(${(XWF + 2).toFixed(1)}, ${(XWF - 4).toFixed(1)}, X)
       * smoothstep(8.0, 9.0, y) * (1.0 - smoothstep(10.0, 12.0, y)) * 0.45;

    d *= smoothstep(${ZH.toFixed(1)}, ${(ZH - 9).toFixed(1)}, abs(z));   // 纵深边缘渐隐
    if (d < 0.02) return 0.0;
    vec3 q = vec3(X, y, z);
    float n = shapeNoise(q * vec3(0.06, 0.08, 0.06) + vec3(0.0, -uTime * 0.01, uTime * 0.004));
    float hi = smoothstep(22.0, 26.0, y) * (1.0 - saturate(tower * 2.0));
    float ci = nz(vec3(X * 0.03, y * 0.25, z * 0.012 + uTime * 0.003)).a;
    float m = mix(n, ci, hi);
    // 覆盖率-噪声重映射：形状越"满"，保留的噪声团块越多 → 蓬松的云边
    float cov = saturate(d * 0.7);
    float c = saturate(remap(m, 1.0 - cov, 1.0, 0.0, 1.0));
    float dn = detailNoise(q * 0.15 + vec3(0.0, -uTime * 0.03, 0.0));
    c = c - dn * 0.35 * (1.0 - c);
    return clamp(c * (1.2 + d), 0.0, 3.0);
  }
`;

export default class FrontScene extends SceneBase {
  static bloom = { strength: 0.3, radius: 0.6, threshold: 0.9 };
  static info = {
    title: '冷锋与暖锋',
    subtitle: '气团 · 锋面抬升 · 锋面天气',
    note: '冷锋移动快，常追上暖锋，把暖空气整体抬离地面，形成锢囚锋。我国春季的"倒春寒"、秋冬的寒潮大风降温，多与冷锋南下有关；江南春季连绵阴雨则常与暖锋、准静止锋相关。',
  };
  static chart = { title: '沿剖面的地面气温与气压', h: 160 };
  static stages = [
    {
      title: '气团相遇 · 形成锋面',
      text: '在同一地区停留较久的大团空气，会拥有相近的温度和湿度，称为气团。当性质不同的冷、暖气团相遇，交界处就是锋面。冷空气密度大，总是像楔子一样位于暖空气下方，所以锋面是一个倾斜的面，锋面附近常有云雨。',
      cam: [8, 36, 120], target: [0, 10, 0], dur: 12,
    },
    {
      title: '冷锋：冷空气主动进攻',
      text: '冷气团推动锋面向暖气团一侧移动。冷空气像推土机一样插入暖空气下方，锋面坡度陡(约 1/50–1/100)，暖湿空气被迫猛烈抬升，形成积雨云带(飑线)：雷暴、大风、短时强降水，范围窄、来得快去得快。过境后气温骤降、气压回升、天气转晴。',
      cam: [XCF - 30, 14, 58], target: [XCF + 4, 13, 0], dur: 14,
    },
    {
      title: '暖锋：暖空气缓慢爬升',
      text: '暖气团主动向冷气团一侧移动，沿冷空气楔缓缓爬升，锋面坡度很小(约 1/150–1/200)。抬升缓慢而范围宽广，形成层状云系：由远到近依次是卷云 → 卷层云 → 高层云 → 雨层云，带来持续时间长、范围大的连续性降水。过境后气温升高、气压稳定。',
      cam: [XWF + 16, 10, 100], target: [XWF + 26, 12, 0], dur: 14,
    },
    {
      title: '天气图上的锋面符号',
      text: '天气图上，蓝色三角代表冷锋、红色半圆代表暖锋，符号所指的方向就是锋面移动的方向。冷锋与暖锋一般围绕一个温带气旋(低压)中心分布，冷锋在后、暖锋在前，整体自西向东移动。',
      cam: [0, 125, 58], target: [0, 0, 0], dur: 11,
    },
    {
      title: '锋面过境：一座小镇的一天',
      text: '让锋面系统自西向东移过小镇：先是高空卷云出现、气压下降；接着云层增厚降低，连续小雨；暖锋过后转暖、雨停；随后冷锋逼近，雷雨大风、骤然降温；冷锋过后气压上升、转为晴冷——这就是天气预报里常说的"锋面过境"。',
      cam: [TOWN_X + 20, 22, 92], target: [TOWN_X - 8, 8, 0], dur: 42,
    },
  ];

  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.fov = 48;
    this.camera.position.set(8, 36, 120);
    this.targetPos.set(0, 10, 0);
    this.controlCfg = { minDistance: 20, maxDistance: 260, maxPolarAngle: Math.PI * 0.5 };

    s.add(makeSky(0x5a7fae, 0xc9d6e2, { exponent: 0.8 }));
    s.fog = new THREE.Fog(0xb6c4d2, 180, 480);
    s.add(new THREE.HemisphereLight(0xcfdcf0, 0x566047, 1.0));
    const sunPos = new THREE.Vector3(-30, 70, 45);
    const sun = new THREE.DirectionalLight(0xfff2de, 1.6);
    sun.position.copy(sunPos);
    s.add(sun);

    s.add(makeGround({ radius: 240, flat: 120, hill: 16, texture: farmlandTexture({ world: 480, seed: 9 }) }));
    const trees = makeTrees(500, { radius: 110, avoid: 0, seed: 5 });
    s.add(trees);

    // ---- moving front system ----
    this.sys = new THREE.Group();
    s.add(this.sys);

    // air masses (translucent wedges)
    const wedge = (fn, x0, x1, color, op) => {
      const shape = new THREE.Shape();
      shape.moveTo(x0, 0);
      const n = 60;
      for (let i = 0; i <= n; i++) {
        const x = x0 + (x1 - x0) * (i / n);
        shape.lineTo(x, Math.max(0.05, fn(x)));
      }
      shape.lineTo(x1, 0);
      const geo = new THREE.ExtrudeGeometry(shape, { depth: ZH * 2, bevelEnabled: false, steps: 1 });
      geo.translate(0, 0, -ZH);
      const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
        color, transparent: true, opacity: op, depthWrite: false, side: THREE.DoubleSide,
      }));
      mesh.renderOrder = 1;
      return mesh;
    };
    this.sys.add(wedge(coldH, -120, XCF, 0x3d86ff, 0.14));
    this.sys.add(wedge(warmH, XWF, 130, 0x3d86ff, 0.14));
    this.sys.add(wedge((x) => 9 * clamp01(Math.min((x - XCF) / 3, (XWF - x) / 3, 1)) + (x < XCF + 3 ? coldH(x) * 0 : 0), XCF, XWF, 0xff9a4a, 0.1));

    // frontal surfaces (striped)
    const surfMat = (col) => new THREE.ShaderMaterial({
      uniforms: { uCol: { value: new THREE.Color(col) }, uT: { value: 0 } },
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: `uniform vec3 uCol; uniform float uT; varying vec3 vP;
        void main(){ float s = step(0.5, fract(vP.z * 0.25 - uT * 0.3)); gl_FragColor = vec4(uCol, 0.18 + 0.12 * s); }`,
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
    });
    const surf = (fn, x0, x1, col) => {
      const geo = new THREE.PlaneGeometry(1, ZH * 2, 60, 1);
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const u = p.getX(i) + 0.5, z = p.getY(i);
        const x = x0 + (x1 - x0) * u;
        p.setXYZ(i, x, fn(x) + 0.05, z);
      }
      const m = new THREE.Mesh(geo, surfMat(col));
      m.renderOrder = 3;
      return m;
    };
    this.cfSurf = surf(coldH, XCF - 60, XCF, 0x5aa0ff);
    this.wfSurf = surf(warmH, XWF, XWF + 63, 0xff6a5a);
    this.sys.add(this.cfSurf, this.wfSurf);

    // weather-map symbols
    const cfMat = new THREE.MeshBasicMaterial({ color: 0x2f7dff, side: THREE.DoubleSide });
    const wfMat = new THREE.MeshBasicMaterial({ color: 0xff3b30, side: THREE.DoubleSide });
    const line = (x, mat) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.12, ZH * 2), mat);
      m.position.set(x, 0.25, 0);
      this.sys.add(m);
    };
    line(XCF, cfMat); line(XWF, wfMat);
    for (let z = -ZH + 3; z < ZH; z += 6) {
      const tri = new THREE.Mesh(new THREE.CircleGeometry(1.5, 3), cfMat);
      tri.rotation.x = -Math.PI / 2;
      tri.position.set(XCF + 0.6, 0.3, z);
      this.sys.add(tri);
      const semi = new THREE.Mesh(new THREE.CircleGeometry(1.3, 20, -Math.PI / 2, Math.PI), wfMat);
      semi.rotation.x = -Math.PI / 2;
      semi.position.set(XWF + 0.2, 0.3, z + 3);
      this.sys.add(semi);
    }

    // airflow arrows
    const arrow = (pts, color) => {
      const curve = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], p[1], ZH - 4)));
      const mat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, depthTest: false });
      const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 48, 0.4, 8, false), mat);
      const head = new THREE.Mesh(new THREE.ConeGeometry(1.1, 2.6, 12), mat);
      head.position.copy(curve.getPoint(1));
      head.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), curve.getTangent(1));
      tube.renderOrder = head.renderOrder = 20;
      this.sys.add(tube, head);
    };
    arrow([[XCF - 44, 3], [XCF - 20, 3.5], [XCF - 3, 2.5]], 0x5aa0ff);                  // 冷空气推进
    arrow([[XCF + 12, 2], [XCF + 5, 4], [XCF + 4, 16], [XCF + 7, 27]], 0xffa45c);        // 暖空气被迫抬升
    arrow([[XWF - 12, 3], [XWF + 2, 4], [XWF + 26, 11], [XWF + 52, 19]], 0xffa45c);       // 沿暖锋爬升
    arrow([[XWF + 60, 3], [XWF + 34, 3], [XWF + 12, 2]], 0x5aa0ff);                       // 锋前冷空气

    // ---- clouds ----
    this.cloud = new VolumeCloud({
      min: [-110, 1, -ZH], max: [130, 37, ZH],
      density: FRONT_GLSL,
      uniforms: { uX0: { value: 0 } },
      sunDir: sunPos.toArray(), sunIntensity: 1.5,
      ambTop: 0xa9bfdc, ambBottom: 0x46505e, sigma: 0.85, lightStep: 0.9, steps: 80, lightSteps: 5, minStep: 0.5,
    });
    s.add(this.cloud.mesh);

    // ---- rain ----
    this.rainGeo = new THREE.BufferGeometry();
    this.rainPos = new Float32Array(RAIN_N * 6);
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rainLines = new THREE.LineSegments(this.rainGeo, new THREE.LineBasicMaterial({
      color: 0xc8d8ee, transparent: true, opacity: 0.5, depthWrite: false,
    }));
    this.rainLines.frustumCulled = false;
    s.add(this.rainLines);
    this.rd = Array.from({ length: RAIN_N }, (_, i) => this._newRain(i, true));

    // ---- town ----
    const town = new THREE.Group();
    const wall = new THREE.MeshStandardMaterial({ color: 0xece4d4 });
    const roof = new THREE.MeshStandardMaterial({ color: 0xa4483a, flatShading: true });
    for (let i = 0; i < 9; i++) {
      const g = new THREE.Group();
      const b = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1, 1.4), wall);
      b.position.y = 0.5;
      const r = new THREE.Mesh(new THREE.ConeGeometry(1.05, 0.8, 4), roof);
      r.rotation.y = Math.PI / 4;
      r.position.y = 1.4;
      g.add(b, r);
      g.position.set(TOWN_X + (i % 3) * 2.4 - 2.4, 0, 12 + Math.floor(i / 3) * 2.4);
      town.add(g);
    }
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 4), new THREE.MeshStandardMaterial({ color: 0x9aa5b0 }));
    pole.position.set(TOWN_X + 4.5, 2, 13);
    this.vane = new THREE.Mesh(new THREE.ConeGeometry(0.35, 1.6, 8), new THREE.MeshStandardMaterial({ color: 0xffcf5a }));
    this.vane.rotation.z = -Math.PI / 2;
    const vaneG = new THREE.Group();
    vaneG.add(this.vane);
    vaneG.position.set(TOWN_X + 4.5, 4.1, 13);
    this.vaneG = vaneG;
    town.add(pole, vaneG);
    s.add(town);
    this.townLabel = makeDynLabel({ worldH: 3.4, width: 520, lines: 2, fontSize: 26 });
    this.townLabel.position.set(TOWN_X, 9, 14);
    s.add(this.townLabel);

    this.X0 = 0;

    this.addLabel('冷气团', -58, 6, ZH - 6, { worldH: 3, fg: '#bcd7ff', stages: [0, 1] });
    this.addLabel('暖气团 (暖区)', (XCF + XWF) / 2, 4, ZH - 6, { worldH: 3, fg: '#ffd2a8', stages: [0] });
    this.addLabel('冷气团', 70, 5, ZH - 6, { worldH: 3, fg: '#bcd7ff', stages: [0, 2] });
    this.addLabel('冷锋 · 坡度陡', XCF - 12, 12, ZH - 3, { worldH: 2.6, stages: [0, 1] });
    this.addLabel('暖锋 · 坡度缓', XWF + 32, 7, ZH - 3, { worldH: 2.6, stages: [0, 2] });
    this.addLabel('积雨云 · 雷阵雨', XCF + 4, 36, 4, { worldH: 3, stages: [1] });
    this.addLabel('暖空气被迫猛烈抬升', XCF + 13, 20, ZH - 4, { worldH: 2.4, stages: [1] });
    this.addLabel('雨层云 · 连续性降雨', XWF + 10, 17, 6, { worldH: 2.6, stages: [2] });
    this.addLabel('高层云', XWF + 34, 21, 4, { worldH: 2.6, stages: [2] });
    this.addLabel('卷云 / 卷层云', XWF + 58, 30, 2, { worldH: 2.6, stages: [2] });
    this.addLabel('▲ 冷锋符号', XCF - 5, 2, -ZH + 6, { worldH: 3, fg: '#8fbaff', stages: [3] });
    this.addLabel('◗ 暖锋符号', XWF + 7, 2, -ZH + 6, { worldH: 3, fg: '#ff9a90', stages: [3] });
    this.addLabel('移动方向 →', 50, 2, -ZH + 6, { worldH: 3, stages: [3] });
  }

  _newRain(i, scatter) {
    const heavy = i % 3 === 0;
    const X = heavy ? rand(XCF - 1, XCF + 8) : rand(XWF - 2, XWF + 22);
    const top = heavy ? 4 : Math.max(2, warmH(X) + 1.5);
    return { X, z: rand(-ZH, ZH), y: scatter ? rand(0, top) : top, top, v: heavy ? rand(22, 30) : rand(12, 16), heavy };
  }

  onStage(i) {
    if (i === 4) this.X0 = -70;
  }

  update(dt) {
    super.update(dt);
    const t = this.t;
    // 锋面过境阶段：系统自西向东移动
    if (this.stage === 4) {
      this.X0 = Math.min(75, this.X0 + dt * 3.6);
    } else {
      this.X0 += (0 - this.X0) * Math.min(1, dt * 1.5);
    }
    this.sys.position.x = this.X0;
    const u = this.cloud.uniforms;
    u.uTime.value = t;
    u.uX0.value = this.X0;
    this.cfSurf.material.uniforms.uT.value = t;
    this.wfSurf.material.uniforms.uT.value = -t;

    // rain
    for (let i = 0; i < RAIN_N; i++) {
      const r = this.rd[i];
      r.y -= r.v * dt * 0.5;
      if (r.y < 0) this.rd[i] = this._newRain(i, false);
      const p = this.rd[i];
      const x = p.X + this.X0 + (p.heavy ? -p.y * 0.08 : 0);
      const len = p.heavy ? 1.3 : 0.8;
      const o = i * 6;
      this.rainPos[o] = x; this.rainPos[o + 1] = p.y; this.rainPos[o + 2] = p.z;
      this.rainPos[o + 3] = x + (p.heavy ? 0.1 : 0); this.rainPos[o + 4] = p.y + len; this.rainPos[o + 5] = p.z;
    }
    this.rainGeo.attributes.position.needsUpdate = true;

    // town
    const X = TOWN_X - this.X0;
    const wx = sfcWx(X);
    this.townX = X;
    this.townLabel.visible = this.labelsOn;
    this.townLabel.userData.set(`小镇 ${sfcT(X).toFixed(0)}℃ · ${sfcP(X).toFixed(0)} hPa · ${wx.wind}\n${wx.sky}`);
    const dir = X < XCF ? Math.PI * 0.75 : X < XWF ? -Math.PI * 0.25 : -Math.PI * 0.6;   // 风向标
    this.vaneG.rotation.y += (dir - this.vaneG.rotation.y) * Math.min(1, dt * 2);
  }

  drawChart(ctx, w, h) {
    const f = frame(ctx, w, h, {
      x: [-80, 100], y: [0, 25], xTicks: [], yTicks: [0, 10, 20], yFmt: (v) => `${v}℃`,
      pad: { l: 30, r: 34, t: 12, b: 14 },
    });
    const { X, Y } = f;
    const P = (p) => f.y0 - ((p - 998) / (1022 - 998)) * (f.y0 - f.y1);
    const tp = [], pp = [];
    for (let x = -80; x <= 100; x += 1) { tp.push([X(x), Y(sfcT(x))]); pp.push([X(x), P(sfcP(x))]); }
    polyline(ctx, [[X(XCF), f.y1], [X(XCF), f.y0]], 'rgba(80,150,255,0.7)', 1.5, [3, 3]);
    polyline(ctx, [[X(XWF), f.y1], [X(XWF), f.y0]], 'rgba(255,90,80,0.7)', 1.5, [3, 3]);
    label(ctx, '冷锋', X(XCF) + 3, f.y0 - 7, C.blue);
    label(ctx, '暖锋', X(XWF) + 3, f.y0 - 7, C.red);
    polyline(ctx, pp, C.blue, 1.6, [4, 3]);
    polyline(ctx, tp, C.orange, 2);
    for (const p of [1000, 1010, 1020]) label(ctx, `${p}`, f.x1 + 4, P(p), C.blue, 'left');
    label(ctx, '— 气温', f.x0 + 4, f.y1 + 2, C.orange);
    label(ctx, '┅ 气压 hPa', f.x0 + 48, f.y1 + 2, C.blue);
    const tx = this.townX ?? TOWN_X;
    if (tx > -80 && tx < 100) {
      polyline(ctx, [[X(tx), f.y1], [X(tx), f.y0]], C.white, 1.5);
      label(ctx, '小镇', X(tx), f.y1 + 14, C.white, 'center');
    }
    label(ctx, '西', f.x0 + 2, f.y0 + 7, C.dim);
    label(ctx, '东 →', f.x1 - 2, f.y0 + 7, C.dim, 'right');
  }

  getStatus() {
    const X = this.townX ?? TOWN_X;
    return {
      label: '小镇天气',
      progress: clamp01((75 - this.X0) / 145),
      text: sfcWx(X).sky,
    };
  }
}
