import { describe, expect, it } from "vitest";
import { calculateFocusFov, MAX_FOV, SkyCameraController } from "../src/sky/camera-controller";
import { raDecToVec3 } from "../src/shared/projection";
import type { Vec3 } from "../src/shared/types";
import * as THREE from "three";

describe("constellation focus", () => {
  it("fits horizontal and adjusted illustration points on a portrait viewport", () => {
    const center: Vec3 = [1, 0, 0];
    const points = [raDecToVec3(-10, 0), raDecToVec3(10, 0), raDecToVec3(0, 18)];
    const camera = new SkyCameraController(0.5);
    camera.setViewportSize(400, 800);
    const fov = calculateFocusFov(center, points, camera.camera.aspect);
    camera.lookAtDirection(center, fov);
    for (const point of points) {
      const projected = new THREE.Vector3(...point).project(camera.camera);
      expect(Math.abs(projected.x)).toBeLessThan(1);
      expect(Math.abs(projected.y)).toBeLessThan(1);
    }
    expect(fov).toBeGreaterThan(40);
  });

  it("uses the maximum FOV for points behind the focus direction", () => {
    expect(calculateFocusFov([1, 0, 0], [[-1, 0, 0]], 1)).toBe(MAX_FOV);
  });
});
