import * as THREE from 'three';
import { makeTextSprite, PointCloud } from '../utils.js';

export class SceneBase {
  constructor(renderer) {
    this.renderer = renderer;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 2000);
    this.targetPos = new THREE.Vector3();
    this.pointMats = [];
    this.labels = [];
    this.t = 0;
    this.flash = 0;
  }

  addPoints(count, texture, opts) {
    const pc = new PointCloud(count, texture, opts);
    this.scene.add(pc.points);
    this.pointMats.push(pc.mat);
    return pc;
  }

  addLabel(text, x, y, z, opts) {
    const s = makeTextSprite(text, opts);
    s.position.set(x, y, z);
    this.scene.add(s);
    this.labels.push(s);
    return s;
  }

  setLabelsVisible(v) {
    for (const l of this.labels) l.visible = v;
  }

  onResize(w, h, dpr) {
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const scale = (h * dpr) / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov * 0.5)));
    for (const m of this.pointMats) m.uniforms.uScale.value = scale;
  }

  update(dt) { this.t += dt; }

  getStatus() { return null; }
}
