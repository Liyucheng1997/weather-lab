import * as THREE from 'three';
import { SceneBase } from './SceneBase.js';
import { makeSky, softTexture, rand, clamp01 } from '../utils.js';

const LIFE = 16;      // 球的寿命(秒)
const SPARK_N = 130;

export default class BallLightningScene extends SceneBase {
  static bloom = { strength: 0.85, radius: 0.55, threshold: 0.6 };
  static info = {
    title: '球状闪电',
    subtitle: '尚未完全解开的大气之谜',
    note: '球状闪电极其罕见，可靠观测记录很少，本演示为基于目击报告的艺术化再现。',
  };
  static stages = [
    {
      title: '雷暴中的发光球体',
      text: '球状闪电多出现在雷暴天气、常紧随一次普通闪电之后，呈直径 10–50 cm 的发光球体，颜色多为橙黄或蓝白，亮度与一盏几十瓦的灯泡相当。',
      cam: [0, 3.4, 15], target: [0, 2.2, 0], dur: 10,
    },
    {
      title: '悬浮 · 漂移 · 穿隙',
      text: '它能在离地一两米处悬浮、缓慢漂移或滚动，不太受风的影响，据报道甚至能穿过门窗缝隙进入室内，持续时间从数秒到数十秒不等——远比普通闪电(约 0.2 秒)长。',
      cam: [6, 2.5, 11], target: [0, 1.8, 0], dur: 12,
    },
    {
      title: '悄然消散或爆裂',
      text: '球状闪电的结局有两种：或逐渐暗淡、无声消失；或伴随一声爆响突然炸裂，留下焦糊味。能量估计在几千到几万焦耳之间。',
      cam: [-5, 3, 12], target: [0, 2, 0], dur: 10,
    },
    {
      title: '硅蒸气假说',
      text: '闪电击中土壤，高温使土壤中的二氧化硅还原成硅蒸气；硅蒸气凝成纳米颗粒团，在空气中缓慢氧化燃烧发光。2012 年我国科研人员在青海首次拍到球状闪电的光谱，检出硅、铁、钙的谱线，为这一假说提供了有力支持。',
      cam: [0, 3.4, 15], target: [0, 2.2, 0], dur: 14,
    },
    {
      title: '其他假说',
      text: '微波空腔(雷电辐射的微波被困在等离子体泡中)、等离子体涡环、气化矿物燃烧等假说也各有支持者。实验室里已能制造出类似的发光球，但要完全重现自然界的球状闪电，仍有很长的路要走。',
      cam: [4, 4, 16], target: [0, 2.2, 0], dur: 12,
    },
  ];


  constructor(renderer) {
    super(renderer);
    const s = this.scene;
    this.camera.position.set(0, 3.4, 15);
    this.targetPos.set(0, 2.2, 0);
    this.controlCfg = { minDistance: 5, maxDistance: 50, maxPolarAngle: Math.PI * 0.52 };

    this.sky = makeSky(0x05080f, 0x11182a, { exponent: 1.3 });
    s.add(this.sky);
    s.fog = new THREE.Fog(0x070a12, 30, 130);

    s.add(new THREE.AmbientLight(0x1a2338, 0.7));

    const ground = new THREE.Mesh(
      new THREE.CircleGeometry(120, 48),
      new THREE.MeshStandardMaterial({ color: 0x141a24, roughness: 0.45, metalness: 0.15 }),
    );
    ground.rotation.x = -Math.PI / 2;
    s.add(ground);

    // fence posts for spatial reference
    const postMat = new THREE.MeshStandardMaterial({ color: 0x2a2f38, roughness: 0.9 });
    for (let i = -4; i <= 4; i++) {
      const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 1.3, 8), postMat);
      post.position.set(i * 3.2, 0.65, -7);
      s.add(post);
      if (i < 4) {
        const rail = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.06, 0.06), postMat);
        rail.position.set(i * 3.2 + 1.6, 1.05, -7);
        s.add(rail);
      }
    }

    // light drizzle
    const RAIN_N = 200;
    this.rainGeo = new THREE.BufferGeometry();
    this.rainPos = new Float32Array(RAIN_N * 6);
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPos, 3));
    this.rainLines = new THREE.LineSegments(this.rainGeo, new THREE.LineBasicMaterial({
      color: 0x8aa5cc, transparent: true, opacity: 0.1,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.rainLines.frustumCulled = false;
    s.add(this.rainLines);
    this.rd = [];
    for (let i = 0; i < RAIN_N; i++) {
      this.rd.push({ x: rand(-25, 25), y: rand(0, 20), z: rand(-25, 25), v: rand(7, 10) });
    }

    // ---- the ball ----
    this.ballGroup = new THREE.Group();
    s.add(this.ballGroup);

    this.ballMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uEnergy: { value: 1 },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vView;
        varying vec3 vPos;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          vView = normalize(-mv.xyz);
          vPos = position;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform float uTime;
        uniform float uEnergy;
        varying vec3 vNormal;
        varying vec3 vView;
        varying vec3 vPos;
        float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
        float noise(vec3 x) {
          vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(hash(i), hash(i + vec3(1,0,0)), f.x),
                         mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
                         mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float fbm(vec3 p) {
          float v = 0.0, a = 0.5;
          for (int i = 0; i < 5; i++) { v += a * noise(p); p *= 2.03; a *= 0.5; }
          return v;
        }
        void main() {
          float fres = pow(1.0 - abs(dot(vNormal, vView)), 1.6);
          float n = fbm(vPos * 3.2 + vec3(0.0, uTime * 0.55, uTime * 0.3));
          float n2 = fbm(vPos * 6.5 - vec3(uTime * 0.8, 0.0, uTime * 0.4));
          float core = smoothstep(0.75, 0.1, fres);
          vec3 hot = vec3(1.0, 0.97, 0.88);
          vec3 mid = vec3(1.0, 0.62, 0.22);
          vec3 rim = vec3(0.95, 0.3, 0.5);
          vec3 col = mix(mix(rim, mid, smoothstep(0.0, 0.6, core)), hot, smoothstep(0.5, 1.0, core + n2 * 0.3));
          float intensity = (0.55 + 0.9 * n) * (1.0 - fres * 0.55) * uEnergy;
          gl_FragColor = vec4(col * intensity * 1.7, 1.0);
        }`,
      blending: THREE.AdditiveBlending,
      transparent: true,
      depthWrite: false,
    });
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.7, 48, 32), this.ballMat);
    this.ballGroup.add(this.ball);

    // glow sprites
    const glowTex = softTexture();
    this.glowIn = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: 0xffb066, transparent: true, opacity: 0.6,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.glowOut = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: 0xff8a4d, transparent: true, opacity: 0.16,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.ballGroup.add(this.glowIn, this.glowOut);

    // inner filaments
    const FIL_SEG = 8 * 6;
    this.filGeo = new THREE.BufferGeometry();
    this.filPos = new Float32Array(FIL_SEG * 6);
    this.filGeo.setAttribute('position', new THREE.BufferAttribute(this.filPos, 3));
    this.filaments = new THREE.LineSegments(this.filGeo, new THREE.LineBasicMaterial({
      color: 0xffe0b8, transparent: true, opacity: 0.8,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    this.filaments.frustumCulled = false;
    this.ballGroup.add(this.filaments);
    this.filTimer = 0;

    // ball light
    this.light = new THREE.PointLight(0xffb070, 60, 60, 2);
    this.ballGroup.add(this.light);

    // explosion flash + sparks
    this.burst = new THREE.Sprite(new THREE.SpriteMaterial({
      map: glowTex, color: 0xfff0d8, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false,
    }));
    s.add(this.burst);
    this.sparkPC = this.addPoints(SPARK_N, softTexture(), { blending: THREE.AdditiveBlending });
    this.sparks = [];
    for (let i = 0; i < SPARK_N; i++) this.sparks.push({ life: 0 });

    // state
    this.state = 'alive';
    this.age = 0;
    this.origin = new THREE.Vector3(0, 0, 0);
    this.distantFlashTimer = rand(4, 9);
    this.distantFlash = 0;

    const dim = { fg: '#8fa0b8', bg: 'rgba(6,10,20,0.8)', stroke: 'rgba(110,140,190,0.3)' };
    this.addLabel('球状闪电 · 直径 10–50 cm', 5.5, 5.2, -2, { worldH: 1.1, ...dim });
    this.addLabel('缓慢漂移 · 持续数秒~数十秒', -6, 1.0, 2, { worldH: 1.0, ...dim });
  }

  reset() {
    this.state = 'alive';
    this.age = 0;
    this.t = 0;
  }

  _wander(t) {
    return new THREE.Vector3(
      3.6 * Math.sin(t * 0.13) + 1.8 * Math.sin(t * 0.31 + 1.7),
      2.0 + 0.55 * Math.sin(t * 0.42) + 0.3 * Math.sin(t * 0.9 + 0.6),
      2.6 * Math.sin(t * 0.17 + 3.1) + 1.4 * Math.sin(t * 0.27 + 0.8),
    );
  }

  _regenFilaments(r) {
    const arr = this.filPos;
    let o = 0;
    for (let f = 0; f < 8; f++) {
      const dir = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize();
      let prev = dir.clone().multiplyScalar(r * 0.1);
      const reach = r * rand(0.8, 1.25);
      for (let i = 1; i <= 6; i++) {
        const p = dir.clone().multiplyScalar((reach * i) / 6);
        p.x += rand(-0.12, 0.12); p.y += rand(-0.12, 0.12); p.z += rand(-0.12, 0.12);
        arr[o++] = prev.x; arr[o++] = prev.y; arr[o++] = prev.z;
        arr[o++] = p.x; arr[o++] = p.y; arr[o++] = p.z;
        prev = p;
      }
    }
    this.filGeo.attributes.position.needsUpdate = true;
  }

  update(dt) {
    super.update(dt);
    const t = this.t;
    this.flash = 0;

    // drizzle
    for (let i = 0; i < this.rd.length; i++) {
      const p = this.rd[i];
      p.y -= p.v * dt;
      if (p.y < 0) { p.y = 20; p.x = rand(-25, 25); p.z = rand(-25, 25); }
      const o = i * 6;
      this.rainPos[o] = p.x; this.rainPos[o + 1] = p.y; this.rainPos[o + 2] = p.z;
      this.rainPos[o + 3] = p.x; this.rainPos[o + 4] = p.y + 0.7; this.rainPos[o + 5] = p.z;
    }
    this.rainGeo.attributes.position.needsUpdate = true;

    // distant storm flicker
    this.distantFlashTimer -= dt;
    if (this.distantFlashTimer <= 0) {
      this.distantFlash = rand(0.1, 0.3);
      this.distantFlashTimer = rand(4, 10);
    }
    this.distantFlash = Math.max(0, this.distantFlash - dt * 1.6);
    this.sky.material.uniforms.uFlash.value = this.distantFlash;

    if (this.state === 'alive') {
      this.age += dt;
      const lifeFrac = this.age / LIFE;
      const energy = (1 - lifeFrac * 0.45) * (0.85 + 0.15 * Math.sin(t * 23) + 0.08 * Math.sin(t * 57));
      const r = 0.7 * (1 - lifeFrac * 0.25);

      const pos = this._wander(t);
      pos.x += this.origin.x;
      pos.z += this.origin.z;
      // small jitter
      pos.x += Math.sin(t * 11.3) * 0.04;
      pos.y += Math.sin(t * 13.7) * 0.04;
      this.ballGroup.position.copy(pos);

      this.ball.scale.setScalar(r / 0.7);
      this.ballMat.uniforms.uTime.value = t;
      this.ballMat.uniforms.uEnergy.value = energy;
      this.glowIn.scale.setScalar(2.4 * r * (1 + 0.06 * Math.sin(t * 19)));
      this.glowIn.material.opacity = 0.35 * energy;
      this.glowOut.scale.setScalar(5.2 * r);
      this.glowOut.material.opacity = 0.08 * energy;
      this.light.intensity = 55 * energy;

      this.filTimer -= dt;
      if (this.filTimer <= 0) {
        this._regenFilaments(r);
        this.filTimer = 0.09;
      }
      this.filaments.material.opacity = 0.35 + 0.5 * Math.random();

      // occasional crackle sparks dripping off
      if (Math.random() < dt * 6) {
        this._spawnSpark(pos, new THREE.Vector3(rand(-1, 1), rand(-0.5, 0.2), rand(-1, 1)).multiplyScalar(rand(0.5, 1.5)));
      }

      if (this.age >= LIFE) {
        this.state = Math.random() < 0.7 ? 'explode' : 'fadeout';
        this.pt = 0;
        if (this.state === 'explode') {
          this.burst.position.copy(pos);
          for (let k = 0; k < 90; k++) {
            const v = new THREE.Vector3(rand(-1, 1), rand(-1, 1), rand(-1, 1)).normalize().multiplyScalar(rand(4, 13));
            this._spawnSpark(pos, v);
          }
        }
      }
    } else if (this.state === 'explode') {
      this.pt += dt;
      const p = clamp01(this.pt / 0.7);
      this.burst.scale.setScalar(1 + p * 16);
      this.burst.material.opacity = (1 - p) * 0.9;
      this.light.intensity = 500 * (1 - p);
      this.flash = (1 - p) * 0.3;
      this.ballGroup.visible = this.pt < 0.05;
      if (p >= 1) { this.state = 'gap'; this.pt = 0; this.burst.material.opacity = 0; }
    } else if (this.state === 'fadeout') {
      this.pt += dt;
      const p = clamp01(this.pt / 1.6);
      const e = (1 - p) * 0.8;
      this.ballMat.uniforms.uEnergy.value = e;
      this.glowIn.material.opacity = 0.5 * e;
      this.glowOut.material.opacity = 0.14 * e;
      this.light.intensity = 60 * e;
      this.filaments.material.opacity = 0.5 * e;
      if (p >= 1) { this.state = 'gap'; this.pt = 0; this.ballGroup.visible = false; }
    } else if (this.state === 'gap') {
      this.pt += dt;
      if (this.pt > 2.4) {
        this.state = 'alive';
        this.age = 0;
        this.origin.set(rand(-3, 3), 2, rand(-2, 2));
        this.ballGroup.visible = true;
      }
    }

    // sparks
    for (let i = 0; i < SPARK_N; i++) {
      const sp = this.sparks[i];
      if (sp.life > 0) {
        sp.life -= dt;
        sp.vy -= 9 * dt;
        sp.x += sp.vx * dt; sp.y += sp.vy * dt; sp.z += sp.vz * dt;
        if (sp.y < 0.02) { sp.y = 0.02; sp.vy *= -0.3; sp.vx *= 0.6; sp.vz *= 0.6; }
        const a = clamp01(sp.life / 0.9);
        this.sparkPC.set(i, sp.x, sp.y, sp.z, 0.16, 1.0, 0.72, 0.35, a);
      } else {
        this.sparkPC.alpha[i] = 0;
      }
    }
    this.sparkPC.commit();
  }

  _spawnSpark(pos, vel) {
    for (const sp of this.sparks) {
      if (sp.life <= 0) {
        sp.x = pos.x; sp.y = pos.y; sp.z = pos.z;
        sp.vx = vel.x; sp.vy = vel.y; sp.vz = vel.z;
        sp.life = rand(0.5, 1.0);
        return;
      }
    }
  }

  getStatus() {
    if (this.state === 'alive') {
      const e = 1 - (this.age / LIFE) * 0.45;
      return { label: '等离子体能量', progress: clamp01(e), text: `存续 ${this.age.toFixed(1)} s` };
    }
    if (this.state === 'explode') return { label: '爆裂', progress: 1, text: '伴随爆响炸裂' };
    if (this.state === 'fadeout') return { label: '消散', progress: 0.2, text: '悄然熄灭…' };
    return { label: '等待', progress: 0, text: '下一次出现…' };
  }
}
