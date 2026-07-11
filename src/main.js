import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

import CloudScene from './scenes/CloudScene.js';
import RainScene from './scenes/RainScene.js';
import LightningScene from './scenes/LightningScene.js';
import BallLightningScene from './scenes/BallLightningScene.js';
import TyphoonScene from './scenes/TyphoonScene.js';

const DEFS = {
  cloud: { name: '云的形成', icon: '☁️', cls: CloudScene },
  rain: { name: '雨的形成', icon: '🌧️', cls: RainScene },
  lightning: { name: '雷电', icon: '⚡', cls: LightningScene },
  ball: { name: '球状闪电', icon: '🔮', cls: BallLightningScene },
  typhoon: { name: '台风', icon: '🌀', cls: TyphoonScene },
};

/* ---------------- renderer & post ---------------- */

const canvas = document.getElementById('gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;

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

/* ---------------- UI refs ---------------- */

const $ = (id) => document.getElementById(id);
const flashEl = $('flash');
const hudLabel = $('hud-label');
const hudFill = $('hud-fill');
const hudText = $('hud-text');

function renderPanel() {
  const info = active.constructor.info;
  $('panel-title').textContent = info.title;
  $('panel-sub').textContent = info.subtitle;
  const ol = $('panel-steps');
  ol.innerHTML = '';
  for (const step of info.steps) {
    const li = document.createElement('li');
    li.textContent = step;
    ol.appendChild(li);
  }
  $('panel-note').textContent = info.note || '';
}

const tabsEl = $('tabs');
for (const [key, def] of Object.entries(DEFS)) {
  const btn = document.createElement('button');
  btn.className = 'tab';
  btn.dataset.key = key;
  btn.innerHTML = `<span class="ico">${def.icon}</span><span>${def.name}</span>`;
  btn.addEventListener('click', () => activate(key));
  tabsEl.appendChild(btn);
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
    s.controls = ctrl;
    built[key] = s;
  }
  if (active) active.controls.enabled = false;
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
  for (const el of tabsEl.children) el.classList.toggle('active', el.dataset.key === key);
}

/* ---------------- toolbar ---------------- */

$('btn-labels').addEventListener('click', (e) => {
  labelsOn = !labelsOn;
  e.currentTarget.classList.toggle('active', labelsOn);
  for (const s of Object.values(built)) s.setLabelsVisible(labelsOn);
});

$('btn-speed').addEventListener('click', (e) => {
  speed = speed >= 4 ? 1 : speed * 2;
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
  if (e.code === 'Space' && e.target === document.body) {
    e.preventDefault();
    togglePause();
  }
});

$('btn-reset').addEventListener('click', () => active?.reset?.());

/* ---------------- resize ---------------- */

addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  for (const s of Object.values(built)) {
    s.onResize(innerWidth, innerHeight, renderer.getPixelRatio());
  }
});

/* ---------------- loop ---------------- */

const clock = new THREE.Clock();
let hudTimer = 0;

renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 0.05);
  if (!active) return;
  if (!paused) active.update(dt * speed);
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
});

activate('cloud');

// debug hook (dev only): manually step frames when rAF is throttled
window.__lab = {
  activate,
  built: () => built,
  step(dt = 1 / 60) {
    active.update(dt);
    active.controls.update();
    composer.render();
  },
  key: () => activeKey,
};
