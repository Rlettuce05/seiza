import * as THREE from "three";
import { raDecToVec3 } from "../shared/projection";
import type { StarID, StarRecord, Vec3 } from "../shared/types";

const VERTEX_SHADER = /* glsl */ `
attribute float aMagnitude;
attribute float aColorIndex;

uniform float uPixelRatio;

varying float vAlpha;
varying vec3 vColor;

vec3 colorFromBV(float bv) {
  float c = clamp(bv, -0.3, 2.0);
  vec3 c0 = vec3(0.6588, 0.7843, 1.0000); // -0.3: #A8C8FF
  vec3 c1 = vec3(0.8863, 0.9216, 1.0000); //  0.0: #E2EBFF
  vec3 c2 = vec3(1.0000, 0.9569, 0.8784); // 0.65: #FFF4E0
  vec3 c3 = vec3(1.0000, 0.7569, 0.5412); //  1.5: #FFC18A
  vec3 c4 = vec3(1.0000, 0.6078, 0.4392); //  2.0: #FF9B70

  if (c <= 0.0) {
    return mix(c0, c1, (c - (-0.3)) / 0.3);
  } else if (c <= 0.65) {
    return mix(c1, c2, c / 0.65);
  } else if (c <= 1.5) {
    return mix(c2, c3, (c - 0.65) / 0.85);
  } else {
    return mix(c3, c4, (c - 1.5) / 0.5);
  }
}

void main() {
  // Keep faint stars visible even when their centre falls between device pixels.
  float sCss = clamp(2.4 + 0.72 * (6.5 - aMagnitude), 2.4, 8.2);
  gl_PointSize = sCss * uPixelRatio;

  float brightness = clamp((6.5 - aMagnitude) / 8.0, 0.0, 1.0);
  vAlpha = 0.40 + 0.60 * pow(brightness, 0.8);
  vColor = colorFromBV(aColorIndex);

  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
varying float vAlpha;
varying vec3 vColor;

void main() {
  vec2 delta = (gl_PointCoord - vec2(0.5)) * 2.0;
  float d = length(delta);
  if (d > 1.0) {
    discard;
  }
  float gauss = exp(-2.5 * d * d) * (1.0 - smoothstep(0.75, 1.0, d));
  gl_FragColor = vec4(vColor, vAlpha * gauss);
}
`;

export interface StarFieldData {
  points: THREE.Points;
  material: THREE.ShaderMaterial;
  starVecMap: Map<StarID, Vec3>;
  starById: Map<StarID, StarRecord>;
  stars: StarRecord[];
  positions: Float32Array;
}

export function createStarField(stars: StarRecord[], pixelRatio: number): StarFieldData {
  const count = stars.length;
  const positions = new Float32Array(count * 3);
  const magnitudes = new Float32Array(count);
  const colorIndices = new Float32Array(count);

  const starVecMap = new Map<StarID, Vec3>();
  const starById = new Map<StarID, StarRecord>();

  for (let i = 0; i < count; i++) {
    const star = stars[i]!;
    const v = raDecToVec3(star.ra, star.dec);
    positions[i * 3] = v[0];
    positions[i * 3 + 1] = v[1];
    positions[i * 3 + 2] = v[2];
    magnitudes[i] = star.magnitude;
    colorIndices[i] = star.color_index;
    starVecMap.set(star.id, v);
    starById.set(star.id, star);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("aMagnitude", new THREE.BufferAttribute(magnitudes, 1));
  geometry.setAttribute("aColorIndex", new THREE.BufferAttribute(colorIndices, 1));

  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uPixelRatio: { value: pixelRatio },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });

  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 20;

  return {
    points,
    material,
    starVecMap,
    starById,
    stars,
    positions,
  };
}
