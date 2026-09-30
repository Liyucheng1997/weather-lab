import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import CloudScene from './scenes/CloudScene.js';
import RainScene from './scenes/RainScene.js';
import PrecipScene from './scenes/PrecipScene.js';
import FrontScene from './scenes/FrontScene.js';
import LightningScene from './scenes/LightningScene.js';
import BallLightningScene from './scenes/BallLightningScene.js';
import TornadoScene from './scenes/TornadoScene.js';
import TyphoonScene from './scenes/TyphoonScene.js';
import EarthquakeScene from './scenes/EarthquakeScene.js';
import VolcanoScene from './scenes/VolcanoScene.js';

const GROUPS = [
  {
    name: '天气',
    items: {
      cloud: { name: '云', icon: '☁️', cls: CloudScene },
      rain: { name: '雨', icon: '🌧️', cls: RainScene },
      precip: { name: '雪·冻雨·冰雹', icon: '❄️', cls: PrecipScene },
      front: { name: '冷暖锋', icon: '🌦️', cls: FrontScene },
      lightning: { name: '雷电', icon: '⚡', cls: LightningScene },
      ball: { name: '球状闪电', icon: '🔮', cls: BallLightningScene },
      tornado: { name: '龙卷风', icon: '🌪️', cls: TornadoScene },
      typhoon: { name: '台风', icon: '🌀', cls: TyphoonScene },
    },
  },
  {
    name: '地质',
    items: {
      quake: { name: '地震', icon: '🏚️', cls: EarthquakeScene },
      volcano: { name: '火山', icon: '🌋', cls: VolcanoScene },
    },
  },
];
const DEFS = Object.assign({}, ...GROUPS.map((g) => g.items));

/* ---------------- renderer & post ---------------- */

const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
const MAX_PR = Math.min(devicePixelRatio, 1.5);
let pixelRatio = MAX_PR;
renderer.setPixelRatio(pixelRatio);
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.localClippingEnabled = true;

const composer = new EffectComposer(renderer);
const renderPass = new RenderPass(new THREE.Scene(), new THREE.PerspectiveCamera());
const bloomPass = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.4, 0.7, 0.85);
composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(new OutputPass());

/* ---------------- state ---------------- */

const built = {};
let activeKey = null;
let active = null;
let paused = false;
let speed = 1;
let labelsOn = true;
let tour = true;      // 导览：自动推进讲解步骤 + 镜头跟随
let tween = null;

/* ---------------- UI refs ---------------- */

const $ = (id) => document.getElementById(id);
const flashEl = $('flash');
const hudLabel = $('hud-label');
const hudFill = $('hud-fill');
const hudText = $('hud-text');
const stepsEl = $('panel-steps');
const ctrlEl = $('panel-controls');
const chartCard = $('chart-card');
const chartCanvas = $('chart');
const chartCtx = chartCanvas.getContext('2d');
const stageBar = $('stage-bar');

function renderPanel() {
  const S = active.constructor;
  $('panel-title').textContent = S.info.title;
  $('panel-sub').textContent = S.info.subtitle;
  stepsEl.innerHTML = '';
  active.getStages().forEach((st, i) => {
    const li = document.createElement('li');
    li.innerHTML = `<div class="st-title"></div><div class="st-text"></div>`;
    li.querySelector('.st-title').textContent = st.title;
    li.querySelector('.st-text').textContent = st.text;
    li.addEventListener('click', () => goStage(i, true));
    stepsEl.appendChild(li);
  });
  $('panel-note').textContent = S.info.note || '';
  renderControls();
  highlightStage();
  // chart
  if (S.chart) {
    chartCard.style.display = '';
    $('chart-title').textContent = S.chart.title;
    const h = S.chart.h || 170;
    chartCanvas.style.height = `${h}px`;
    const dpr = Math.min(devicePixelRatio, 2);
    chartCanvas.width = chartCanvas.clientWidth * dpr;
    chartCanvas.height = h * dpr;
  } else {
    chartCard.style.display = 'none';
  }
}

function renderControls() {
  ctrlEl.innerHTML = '';
  const ctrls = active.getControls?.();
  if (!ctrls) return;
  for (const c of ctrls) {
    const row = document.createElement('div');
    row.className = 'ctrl-row';
    const lab = document.createElement('span');
    lab.className = 'ctrl-label';
    lab.textContent = c.label;
    row.appendChild(lab);
    const seg = document.createElement('div');
    seg.className = 'seg';
    for (const o of c.options) {
      const b = document.createElement('button');
      b.textContent = o.label;
      b.classList.toggle('active', o.value === c.value);
      b.addEventListener('click', () => {
        c.set(o.value);
        if (c.rebuild) renderPanel(); else renderControls();
      });
      seg.appendChild(b);
    }
    row.appendChild(seg);
    ctrlEl.appendChild(row);
  }
}

function highlightStage() {
  const i = active.stage;
  renderControls();
  [...stepsEl.children].forEach((li, k) => li.classList.toggle('active', k === i));
  const n = active.getStages().length;
  const st = active.getStages()[i];
  $('stage-idx').textContent = `${i + 1} / ${n}`;
  $('stage-name').textContent = st ? st.title : '';
  $('stage-text').textContent = st ? st.text : '';
  stageBar.style.display = n ? '' : 'none';
  const li = stepsEl.children[i];
  if (li) li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function goStage(i, user = false) {
  active.setStage(i);
  active.stageDirty = false;
  highlightStage();
  if (user || tour) flyToStage();
}

function flyToStage() {
  const st = active.getStages()[active.stage];
  if (!st || !st.cam) return;
  const ctrl = active.controls;
  tween = {
    scene: active,
    p0: active.camera.position.clone(),
    t0: ctrl.target.clone(),
    p1: new THREE.Vector3(...st.cam),
    t1: new THREE.Vector3(...(st.target || active.targetPos.toArray())),
    k: 0,
  };
}

const tabsEl = $('tabs');
for (const g of GROUPS) {
  const grp = document.createElement('div');
  grp.className = 'tab-group';
  grp.innerHTML = `<span class="grp-name">${g.name}</span>`;
  for (const [key, def] of Object.entries(g.items)) {
    const btn = document.createElement('button');
    btn.className = 'tab';
    btn.dataset.key = key;
    btn.innerHTML = `<span class="ico">${def.icon}</span><span class="nm">${def.name}</span>`;
    btn.addEventListener('click', () => activate(key));
    grp.appendChild(btn);
  }
  tabsEl.appendChild(grp);
}

function activate(key) {
  if (key === activeKey) return;
  if (!built[key]) {
    const s = new DEFS[key].cls(renderer);
    s.onResize(innerWidth, innerHeight, renderer.getPixelRatio());
    s.setLabelsVisible(labelsOn);
    s.camera.lookAt(s.targetPos);
    const ctrl = new OrbitControls(s.camera, canvas);
    ctrl.enableDamping = true;
    ctrl.dampingFactor = 0.08;
    ctrl.target.copy(s.targetPos);
    Object.assign(ctrl, s.controlCfg || {});
    ctrl.enabled = false;
    ctrl.addEventListener('start', () => { if (tween && tween.scene === s) tween = null; });
    s.controls = ctrl;
    built[key] = s;
    s.setStage(0);
  }
  if (active) active.controls.enabled = false;
  tween = null;
  activeKey = key;
  active = built[key];
  active.controls.enabled = true;
  renderPass.scene = active.scene;
  renderPass.camera = active.camera;
  const b = active.constructor.bloom || { strength: 0.4, radius: 0.7, threshold: 0.85 };
  bloomPass.strength = b.strength;
  bloomPass.radius = b.radius;
  bloomPass.threshold = b.threshold;
  renderPanel();
  for (const el of tabsEl.querySelectorAll('.tab')) el.classList.toggle('active', el.dataset.key === key);
  try { history.replaceState(null, '', `#${key}`); } catch { /* ignore */ }
}

/* ---------------- toolbar ---------------- */

$('btn-labels').addEventListener('click', (e) => {
  labelsOn = !labelsOn;
  e.currentTarget.classList.toggle('active', labelsOn);
  for (const s of Object.values(built)) s.setLabelsVisible(labelsOn);
});

$('btn-tour').addEventListener('click', (e) => {
  tour = !tour;
  e.currentTarget.classList.toggle('active', tour);
  if (tour) { active.stageT = 0; flyToStage(); }
});

$('btn-speed').addEventListener('click', (e) => {
  speed = speed >= 4 ? 0.5 : speed * 2;
  e.currentTarget.textContent = `×${speed}`;
});

const pauseBtn = $('btn-pause');
function togglePause() {
  paused = !paused;
  pauseBtn.textContent = paused ? '▶' : '⏸';
  pauseBtn.classList.toggle('active', paused);
}
pauseBtn.addEventListener('click', togglePause);
addEventListener('keydown', (e) => {
  if (e.target !== document.body) return;
  if (e.code === 'Space') { e.preventDefault(); togglePause(); }
  if (e.code === 'ArrowRight') goStage(active.stage + 1, true);
  if (e.code === 'ArrowLeft') goStage(active.stage - 1, true);
});

$('btn-reset').addEventListener('click', () => {
  active?.reset?.();
  goStage(0, true);
});
$('stage-prev').addEventListener('click', () => goStage(active.stage - 1, true));
$('stage-next').addEventListener('click', () => goStage(active.stage + 1, true));

/* ---------------- resize ---------------- */

function applySize() {
  renderer.setPixelRatio(pixelRatio);
  composer.setPixelRatio(pixelRatio);
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
}

/* 自适应分辨率：体积云光线步进较重，帧率不足时自动降低渲染分辨率 */
let perfAcc = 0, perfN = 0;
function adaptQuality(dt) {
  if (document.visibilityState !== 'visible') return;
  perfAcc += dt; perfN++;
  if (perfAcc < 2) return;
  const avg = perfAcc / perfN;
  perfAcc = 0; perfN = 0;
  let next = pixelRatio;
  if (avg > 1 / 32 && pixelRatio > 0.6) next = Math.max(0.6, pixelRatio - 0.2);
  else if (avg < 1 / 55 && pixelRatio < MAX_PR) next = Math.min(MAX_PR, pixelRatio + 0.1);
  if (next !== pixelRatio) {
    pixelRatio = next;
    applySize();
    for (const s of Object.values(built)) s.onResize(innerWidth, innerHeight, renderer.getPixelRatio());
  }
}

addEventListener('resize', () => {
  applySize();
  for (const s of Object.values(built)) {
    s.onResize(innerWidth, innerHeight, renderer.getPixelRatio());
  }
  if (active) renderPanel();
});

/* ---------------- loop ---------------- */

const clock = new THREE.Clock();
let hudTimer = 0;
let chartTimer = 0;
const ease = (k) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

function frame(dt) {
  if (!active) return;
  const S = active.constructor;
  if (!paused) {
    active.update(dt * speed);
    // 导览：非时间线场景按停留时长自动推进
    const stages = active.getStages();
    if (tour && !S.timeline && stages.length) {
      const st = stages[active.stage];
      if (active.stageT > (st.dur || 12)) goStage(active.stage + 1);
    }
  }
  if (active.stageDirty) {
    active.stageDirty = false;
    highlightStage();
    if (tour) flyToStage();
  }
  if (tween && tween.scene === active) {
    tween.k = Math.min(1, tween.k + dt / 2.2);
    const e = ease(tween.k);
    active.camera.position.lerpVectors(tween.p0, tween.p1, e);
    active.controls.target.lerpVectors(tween.t0, tween.t1, e);
    if (tween.k >= 1) tween = null;
  }
  active.controls.update();
  composer.render();

  flashEl.style.opacity = active.flash || 0;

  hudTimer -= dt;
  if (hudTimer <= 0) {
    hudTimer = 0.12;
    const st = active.getStatus?.();
    if (st) {
      hudLabel.textContent = st.label;
      hudFill.style.width = `${Math.round((st.progress || 0) * 100)}%`;
      hudText.textContent = st.text || '';
    }
  }
  chartTimer -= dt;
  if (chartTimer <= 0 && S.chart && active.drawChart) {
    chartTimer = 1 / 20;
    const w = chartCanvas.width, h = chartCanvas.height;
    const dpr = w / Math.max(1, chartCanvas.clientWidth);
    chartCtx.setTransform(1, 0, 0, 1, 0, 0);
    chartCtx.clearRect(0, 0, w, h);
    chartCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    active.drawChart(chartCtx, w / dpr, h / dpr);
  }
}

renderer.setAnimationLoop(() => {
  const raw = clock.getDelta();
  adaptQuality(raw);
  frame(Math.min(raw, 0.05));
});

const initial = location.hash.slice(1);
activate(DEFS[initial] ? initial : 'cloud');

// debug hook (dev only): manually step frames when rAF is throttled
window.__lab = {
  activate,
  goStage,
  built: () => built,
  active: () => active,
  step(dt = 1 / 60, n = 1) { for (let i = 0; i < n; i++) frame(dt); },
  key: () => activeKey,
};
