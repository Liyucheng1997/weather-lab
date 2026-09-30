import * as THREE from 'three';
import { getNoiseTexture } from './noise3d.js';

/*
 * 光线步进体积云 (ray-marched volumetric cloud)
 *
 * 在一个轴对齐包围盒内做光线步进：
 *   - 场景自定义 GLSL 密度函数 density(p)（世界坐标）
 *   - 向太阳方向做少量次级步进求透射率 (Beer 定律)
 *   - 双瓣 Henyey-Greenstein 相函数 + 多次散射近似 → 银边、暗底、厚云内部的柔和亮度
 *   - 能量守恒的积分形式，输出预乘 alpha
 *   - 可选内部光源 (闪电、熔岩映照) 与自定义反照率 / 自发光
 */

const COMMON = /* glsl */ `
  #define PI 3.14159265
  precision highp sampler3D;
  uniform sampler3D uNoise;
  uniform vec3 uBoxMin, uBoxMax;
  uniform float uTime;
  float saturate(float v) { return clamp(v, 0.0, 1.0); }
  float remap(float v, float a, float b, float c, float d) { return c + (v - a) / (b - a) * (d - c); }
  float remapC(float v, float a, float b, float c, float d) { return c + saturate((v - a) / (b - a)) * (d - c); }
  vec4 nz(vec3 p) { return texture(uNoise, p); }
  // 花椰菜状大形噪声
  float shapeNoise(vec3 p) {
    vec4 n = texture(uNoise, p);
    float w = n.g * 0.75 + n.b * 0.25;
    return saturate(remap(n.r, w - 1.0, 1.0, 0.0, 1.0));
  }
  // 边缘细节
  float detailNoise(vec3 p) {
    vec4 n = texture(uNoise, p);
    return n.b * 0.55 + n.g * 0.25 + n.a * 0.2;
  }
  float sdEllipsoid(vec3 p, vec3 r) {
    float k0 = length(p / r);
    float k1 = length(p / (r * r));
    return k0 * (k0 - 1.0) / k1;
  }
  float smin(float a, float b, float k) {
    float h = saturate(0.5 + 0.5 * (b - a) / k);
    return mix(b, a, h) - k * h * (1.0 - h);
  }
`;

const VERT = /* glsl */ `
  varying vec3 vWorld;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vWorld = w.xyz;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;

function buildFrag({ head = '', density, albedo, emission, clip }) {
  return /* glsl */ `
  ${COMMON}
  uniform vec3 uSunDir, uSunCol, uAmbTop, uAmbBot;
  uniform float uSigma, uLightStep, uMinStep, uOpacity;
  uniform vec3 uGlowPos, uGlowCol;
  uniform float uGlowRad, uGlow;
  varying vec3 vWorld;
  ${head}
  ${density}
  ${albedo || 'vec3 albedo(vec3 p, float d) { return vec3(1.0); }'}
  ${emission || 'vec3 emission(vec3 p, float d) { return vec3(0.0); }'}
  ${clip || 'vec2 clipRay(vec3 ro, vec3 rd, vec2 t) { return t; }'}

  vec2 boxHit(vec3 ro, vec3 rd) {
    vec3 inv = 1.0 / rd;
    vec3 t0 = (uBoxMin - ro) * inv, t1 = (uBoxMax - ro) * inv;
    vec3 tn = min(t0, t1), tf = max(t0, t1);
    return vec2(max(max(tn.x, tn.y), tn.z), min(min(tf.x, tf.y), tf.z));
  }
  float hg(float c, float g) {
    float g2 = g * g;
    return (1.0 - g2) / (4.0 * PI * pow(1.0 + g2 - 2.0 * g * c, 1.5));
  }

  void main() {
    vec3 ro = cameraPosition;
    vec3 rd = normalize(vWorld - ro);
    vec2 h = boxHit(ro, rd);
    vec2 tc = clipRay(ro, rd, vec2(max(h.x, 0.0), h.y));
    float t0 = tc.x, t1 = tc.y;
    if (t1 <= t0) discard;
    float stepL = max((t1 - t0) / float(STEPS), uMinStep);
    float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uTime * 0.0);
    float t = t0 + stepL * jit;

    float cosT = dot(rd, uSunDir);
    float phase = mix(hg(cosT, 0.65), hg(cosT, -0.2), 0.35) * 4.0 * PI;

    float Tr = 1.0;
    vec3 col = vec3(0.0);
    for (int i = 0; i < STEPS; i++) {
      if (t > t1 || Tr < 0.015) break;
      vec3 p = ro + rd * t;
      float d = density(p);
      if (d > 0.003) {
        float sig = d * uSigma;
        // 太阳方向透射率
        float ld = 0.0, ls = uLightStep;
        vec3 lp = p;
        for (int j = 0; j < LSTEPS; j++) {
          lp += uSunDir * ls * 0.5;
          ld += density(lp) * ls;
          lp += uSunDir * ls * 0.5;
          ls *= 1.7;
        }
        ld *= uSigma;
        // 多次散射近似 (Wrenninge)
        float sunL = 0.0, a = 1.0, c = 1.0, pm = 1.0;
        for (int k = 0; k < 3; k++) {
          sunL += a * exp(-ld * c) * mix(0.8, phase, pm);
          a *= 0.45; c *= 0.3; pm *= 0.3;
        }
        // 粉末效应：云体内部向阳面略暗，边缘更亮
        sunL *= 1.0 - 0.45 * exp(-sig * 3.0);
        float hf = saturate((p.y - uBoxMin.y) / (uBoxMax.y - uBoxMin.y));
        vec3 amb = mix(uAmbBot, uAmbTop, hf);
        vec3 S = albedo(p, d) * (uSunCol * sunL + amb);
        vec3 gd = p - uGlowPos;
        S += uGlowCol * uGlow * exp(-dot(gd, gd) / (uGlowRad * uGlowRad));
        S += emission(p, d);
        float att = exp(-sig * stepL);
        col += Tr * S * (1.0 - att);
        Tr *= att;
      }
      t += stepL;
    }
    float alpha = (1.0 - Tr) * uOpacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col * uOpacity, alpha);
  }
  `;
}

export class VolumeCloud {
  /**
   * @param {object} o
   * @param {number[]} o.min 包围盒最小角
   * @param {number[]} o.max 包围盒最大角
   * @param {string} o.density GLSL: float density(vec3 p)
   * @param {string} [o.head] 额外 uniform 声明/辅助函数
   * @param {string} [o.albedo] GLSL: vec3 albedo(vec3 p, float d)
   * @param {string} [o.emission] GLSL: vec3 emission(vec3 p, float d)
   * @param {string} [o.clip] GLSL: vec2 clipRay(vec3 ro, vec3 rd, vec2 t) 收紧步进区间(剖面等)
   */
  constructor(o) {
    const min = new THREE.Vector3(...o.min), max = new THREE.Vector3(...o.max);
    this.min = min; this.max = max;
    this.uniforms = {
      uNoise: { value: getNoiseTexture() },
      uBoxMin: { value: min },
      uBoxMax: { value: max },
      uTime: { value: 0 },
      uSunDir: { value: new THREE.Vector3(...(o.sunDir || [0.5, 0.8, 0.3])).normalize() },
      uSunCol: { value: new THREE.Color(o.sunColor ?? 0xfff3e0).multiplyScalar(o.sunIntensity ?? 1.4) },
      uAmbTop: { value: new THREE.Color(o.ambTop ?? 0x9fb8d8) },
      uAmbBot: { value: new THREE.Color(o.ambBottom ?? 0x44505e) },
      uSigma: { value: o.sigma ?? 1.0 },
      uLightStep: { value: o.lightStep ?? 0.6 },
      uMinStep: { value: o.minStep ?? 0.12 },
      uOpacity: { value: 1 },
      uGlowPos: { value: new THREE.Vector3() },
      uGlowCol: { value: new THREE.Color(0x9fb8ff) },
      uGlowRad: { value: 6 },
      uGlow: { value: 0 },
      ...(o.uniforms || {}),
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: buildFrag(o),
      defines: { STEPS: o.steps ?? 64, LSTEPS: o.lightSteps ?? 6 },
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
      side: THREE.FrontSide,
    });
    const size = max.clone().sub(min);
    const geo = new THREE.BoxGeometry(size.x, size.y, size.z);
    geo.translate((min.x + max.x) / 2, (min.y + max.y) / 2, (min.z + max.z) / 2);
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = o.renderOrder ?? 2;
    // 相机进入包围盒时改画背面，保证仍能看到云
    this.mesh.onBeforeRender = (r, s, cam) => {
      const p = cam.position, m = 0.5;
      const inside = p.x > min.x - m && p.x < max.x + m && p.y > min.y - m && p.y < max.y + m
        && p.z > min.z - m && p.z < max.z + m;
      this.material.side = inside ? THREE.BackSide : THREE.FrontSide;
      this.material.depthTest = !inside;
    };
  }

  set time(v) { this.uniforms.uTime.value = v; }
}
