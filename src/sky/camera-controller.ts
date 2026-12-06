import * as THREE from "three";
import { clamp, raDecToVec3 } from "../shared/projection";
import type { Vec3 } from "../shared/types";

export const MIN_FOV = 12;
export const MAX_FOV = 100;
export const INITIAL_FOV = 60;

function lookQuaternion(dir: Vec3): THREE.Quaternion {
  const target = new THREE.Vector3(...dir).normalize();
  const north = new THREE.Vector3(0, 0, 1);
  const up = north.clone().addScaledVector(target, -north.dot(target));
  if (up.lengthSq() < 1e-8) up.set(0, 1, 0);
  else up.normalize();
  return new THREE.Quaternion().setFromRotationMatrix(
    new THREE.Matrix4().lookAt(new THREE.Vector3(0, 0, 0), target, up)
  );
}

/** Vertical FOV that contains the points for this camera orientation and aspect. */
export function calculateFocusFov(dir: Vec3, points: readonly Vec3[], aspect: number): number {
  const inverseOrientation = lookQuaternion(dir).invert();
  let halfHeight = Math.tan(10 * Math.PI / 180);
  for (const point of points) {
    const v = new THREE.Vector3(...point).applyQuaternion(inverseOrientation);
    if (v.z >= -1e-8) return MAX_FOV;
    halfHeight = Math.max(halfHeight, 1.1 * Math.abs(v.y / v.z), 1.1 * Math.abs(v.x / v.z) / Math.max(aspect, 1e-8));
  }
  return clamp(2 * Math.atan(halfHeight) * 180 / Math.PI, 20, MAX_FOV);
}

interface FocusAnimation {
  startQuat: THREE.Quaternion;
  endQuat: THREE.Quaternion;
  startFov: number;
  endFov: number;
  startTimeMs: number;
  durationMs: number;
}

export class SkyCameraController {
  readonly camera: THREE.PerspectiveCamera;
  private anim: FocusAnimation | null = null;
  private viewportWidth = 1280;
  private viewportHeight = 720;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(INITIAL_FOV, aspect, 0.05, 10);
    this.camera.position.set(0, 0, 0);
    this.resetInitialView();
  }

  /**
   * Initial look direction: near Winter Triangle (RA=90 deg, Dec=10 deg), up=(0,0,1) (spec 3.2).
   */
  resetInitialView(): void {
    const dir = raDecToVec3(90, 10);
    this.lookAtDirection(dir, INITIAL_FOV);
  }

  setViewportSize(widthCss: number, heightCss: number): void {
    this.viewportWidth = Math.max(1, widthCss);
    this.viewportHeight = Math.max(1, heightCss);
    this.camera.aspect = this.viewportWidth / this.viewportHeight;
    this.camera.updateProjectionMatrix();
  }

  getFov(): number {
    return this.camera.fov;
  }

  setFov(nextFov: number): void {
    const clamped = clamp(nextFov, MIN_FOV, MAX_FOV);
    if (clamped !== this.camera.fov) {
      this.camera.fov = clamped;
      this.camera.updateProjectionMatrix();
    }
  }

  /**
   * Rotate sky smoothly without gimbal lock using camera-local axis quaternions.
   */
  rotateByDrag(dxCss: number, dyCss: number): void {
    this.cancelAnimation();
    const radPerPx = (this.camera.fov * Math.PI) / 180 / this.viewportHeight;
    const yawAngle = dxCss * radPerPx;
    const pitchAngle = dyCss * radPerPx;

    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize();
    const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion).normalize();

    const qYaw = new THREE.Quaternion().setFromAxisAngle(camUp, yawAngle);
    const qPitch = new THREE.Quaternion().setFromAxisAngle(camRight, pitchAngle);

    this.camera.quaternion.premultiply(qYaw);
    this.camera.quaternion.premultiply(qPitch);
    this.camera.quaternion.normalize();
    this.camera.updateMatrixWorld();
  }

  zoomByFactor(factor: number): void {
    this.cancelAnimation();
    this.setFov(this.camera.fov * factor);
  }

  zoomByWheel(deltaY: number): void {
    this.cancelAnimation();
    const factor = Math.exp(deltaY * 0.0012);
    this.setFov(this.camera.fov * factor);
  }

  lookAtDirection(dir: Vec3, fov = this.camera.fov): void {
    this.cancelAnimation();
    this.camera.quaternion.copy(this.computeLookQuaternion(dir));
    this.setFov(fov);
    this.camera.updateMatrixWorld();
  }

  focusOn(dir: Vec3, targetFov: number, reducedMotion: boolean): void {
    const clampedFov = clamp(targetFov, MIN_FOV, MAX_FOV);
    const endQuat = this.computeLookQuaternion(dir);
    if (reducedMotion) {
      this.anim = null;
      this.camera.quaternion.copy(endQuat);
      this.setFov(clampedFov);
      this.camera.updateMatrixWorld();
      return;
    }

    this.anim = {
      startQuat: this.camera.quaternion.clone(),
      endQuat,
      startFov: this.camera.fov,
      endFov: clampedFov,
      startTimeMs: performance.now(),
      durationMs: 480,
    };
  }

  cancelAnimation(): void {
    this.anim = null;
  }

  update(nowMs = performance.now()): boolean {
    if (!this.anim) return false;
    const elapsed = nowMs - this.anim.startTimeMs;
    const rawT = Math.min(1, Math.max(0, elapsed / this.anim.durationMs));
    // Smoothstep ease
    const t = rawT * rawT * (3 - 2 * rawT);

    this.camera.quaternion.slerpQuaternions(this.anim.startQuat, this.anim.endQuat, t);
    this.setFov(this.anim.startFov + (this.anim.endFov - this.anim.startFov) * t);
    this.camera.updateMatrixWorld();

    if (rawT >= 1) {
      this.anim = null;
    }
    return true;
  }

  private computeLookQuaternion(dir: Vec3): THREE.Quaternion {
    return lookQuaternion(dir);
  }
}
