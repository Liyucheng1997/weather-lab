import * as THREE from 'three';
import { makeTextSprite, PointCloud } from '../utils.js';

/*
 * 场景基类
 *
 * 分步讲解 (stages)：子类声明 static stages = [{ title, text, cam, target, dur }]
 *   - cam/target：该步骤的推荐机位，导览模式下相机会平滑飞过去
 *   - dur：导览模式下自动停留时长(秒)
 *   - static timeline = true 的场景由模拟本身推进步骤(地震、火山等有先后因果的过程)
 * 标注可以只在部分步骤显示：addLabel(text, x, y, z, { stages: [1, 2] })
 */
export class SceneBase {
  static stages = [];
  static timeline = false;

  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 3000);
    this.targetPos = new THREE.Vector3();
    this.pointMats = [];
    this.labels = [];
    this.labelsOn = true;
    this.t = 0;
    this.flash = 0;
    this.stage = 0;
    this.stageT = 0;
    this.stageDirty = true;
  }

  addPoints(count, texture, opts) {
    const pc = new PointCloud(count, texture, opts);
    this.scene.add(pc.points);
    this.pointMats.push(pc.mat);
    return pc;
  }

  addLabel(text, x, y, z, opts = {}) {
    const s = makeTextSprite(text, opts);
    s.position.set(x, y, z);
    s.userData.stages = opts.stages || null;
    this.scene.add(s);
    this.labels.push(s);
    this._applyLabels();
    return s;
  }

  _applyLabels() {
    for (const l of this.labels) {
      const st = l.userData.stages;
      l.visible = this.labelsOn && (!st || st.includes(this.stage));
    }
  }

  setLabelsVisible(v) {
    this.labelsOn = v;
    this._applyLabels();
  }

  /** 讲解步骤表（子类可按当前参数返回不同的步骤） */
  getStages() { return this.constructor.stages; }

  /** 切换讲解步骤；子类可覆写 onStage 以跳转模拟状态 */
  setStage(i) {
    const n = this.getStages().length;
    if (!n) return;
    this.stage = ((i % n) + n) % n;
    this.stageT = 0;
    this.stageDirty = true;
    this._applyLabels();
    this.onStage(this.stage);
  }

  nextStage() { this.setStage(this.stage + 1); }

  onStage() {}

  onResize(w, h, dpr) {
    // 竖屏时放大视角，让横向构图的机位仍能看全
    if (this._baseFov === undefined) this._baseFov = this.camera.fov;
    const aspect = w / h;
    this.camera.fov = aspect < 1 ? Math.min(80, this._baseFov * (1 + (1 - aspect) * 0.9)) : this._baseFov;
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    const scale = (h * dpr) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)));
    for (const m of this.pointMats) m.uniforms.uScale.value = scale;
  }

  update(dt) {
    this.t += dt;
    this.stageT += dt;
  }

  getStatus() { return null; }

  /** 面板中的可选参数：[{ label, options: [{ value, label }], value, set(v) }] */
  getControls() { return null; }
}
