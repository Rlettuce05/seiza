import * as THREE from "three";
import type { Vec3 } from "../shared/types";

const VERTEX_SHADER = /* glsl */ `
attribute vec3 aPosB;
attribute float aEndFlag;
attribute float aSide;

uniform vec2 uResolutionCss;
uniform float uLineWidth;

varying float vSide;

void main() {
  vSide = aSide;

  vec3 vA = (modelViewMatrix * vec4(position, 1.0)).xyz;
  vec3 vB = (modelViewMatrix * vec4(aPosB, 1.0)).xyz;

  float zNear = -0.05;
  if (vA.z >= zNear && vB.z >= zNear) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    return;
  }
  if (vA.z >= zNear) {
    float t = (zNear - vA.z) / (vB.z - vA.z);
    vA = mix(vA, vB, t);
  } else if (vB.z >= zNear) {
    float t = (zNear - vB.z) / (vA.z - vB.z);
    vB = mix(vB, vA, t);
  }

  vec4 cA = projectionMatrix * vec4(vA, 1.0);
  vec4 cB = projectionMatrix * vec4(vB, 1.0);

  vec2 ndcA = cA.xy / cA.w;
  vec2 ndcB = cB.xy / cB.w;

  vec2 pxA = ndcA * uResolutionCss * 0.5;
  vec2 pxB = ndcB * uResolutionCss * 0.5;

  vec2 dir = pxB - pxA;
  float len = length(dir);
  vec2 unitDir = len > 1e-4 ? dir / len : vec2(1.0, 0.0);
  vec2 normal = vec2(-unitDir.y, unitDir.x);

  // Pad width slightly for smooth AA edge
  float padWidth = uLineWidth + 0.8;
  vec2 offsetNdc = normal * aSide * (padWidth / uResolutionCss);

  vec4 clipCenter = mix(cA, cB, aEndFlag);
  clipCenter.xy += offsetNdc * clipCenter.w;
  gl_Position = clipCenter;
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform vec3 uColor;
uniform float uOpacity;
uniform float uLineWidth;

varying float vSide;

void main() {
  float halfW = (uLineWidth + 0.8) * 0.5;
  float distPx = abs(vSide) * halfW;
  float aa = 1.0 - smoothstep(max(0.0, uLineWidth * 0.5 - 0.5), uLineWidth * 0.5 + 0.4, distPx);
  float alpha = uOpacity * aa;
  if (alpha <= 0.002) {
    discard;
  }
  gl_FragColor = vec4(uColor, alpha);
}
`;

export interface RibbonMeshHandle {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
  setPolylines: (polylines: readonly (readonly Vec3[])[]) => void;
  setStyle: (colorHex: number, opacity: number, lineWidthCss: number) => void;
  setResolution: (widthCss: number, heightCss: number) => void;
  dispose: () => void;
}

export function createRibbonMesh(
  colorHex: number,
  opacity: number,
  lineWidthCss: number,
  renderOrder: number
): RibbonMeshHandle {
  const geometry = new THREE.BufferGeometry();
  const material = new THREE.ShaderMaterial({
    vertexShader: VERTEX_SHADER,
    fragmentShader: FRAGMENT_SHADER,
    uniforms: {
      uResolutionCss: { value: new THREE.Vector2(1280, 720) },
      uLineWidth: { value: lineWidthCss },
      uColor: { value: new THREE.Color(colorHex) },
      uOpacity: { value: opacity },
    },
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = renderOrder;
  mesh.visible = false;

  const setPolylines = (polylines: readonly (readonly Vec3[])[]) => {
    let segCount = 0;
    for (const pl of polylines) {
      if (pl.length >= 2) {
        segCount += pl.length - 1;
      }
    }

    if (segCount === 0) {
      mesh.visible = false;
      geometry.setIndex([]);
      geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
      geometry.setAttribute("aPosB", new THREE.BufferAttribute(new Float32Array(0), 3));
      geometry.setAttribute("aEndFlag", new THREE.BufferAttribute(new Float32Array(0), 1));
      geometry.setAttribute("aSide", new THREE.BufferAttribute(new Float32Array(0), 1));
      return;
    }

    mesh.visible = true;
    const vertCount = segCount * 4;
    const posA = new Float32Array(vertCount * 3);
    const posB = new Float32Array(vertCount * 3);
    const endFlag = new Float32Array(vertCount);
    const side = new Float32Array(vertCount);
    const indices = new Uint32Array(segCount * 6);

    let vCursor = 0;
    let iCursor = 0;

    for (const pl of polylines) {
      for (let i = 0; i < pl.length - 1; i++) {
        const p0 = pl[i]!;
        const p1 = pl[i + 1]!;
        const baseV = vCursor;

        // 4 vertices for segment (p0 -> p1)
        const corners: Array<[number, number]> = [
          [0, -1],
          [0, 1],
          [1, -1],
          [1, 1],
        ];
        for (let c = 0; c < 4; c++) {
          const [ef, s] = corners[c]!;
          const v3 = vCursor * 3;
          posA[v3] = p0[0];
          posA[v3 + 1] = p0[1];
          posA[v3 + 2] = p0[2];
          posB[v3] = p1[0];
          posB[v3 + 1] = p1[1];
          posB[v3 + 2] = p1[2];
          endFlag[vCursor] = ef;
          side[vCursor] = s;
          vCursor++;
        }

        indices[iCursor++] = baseV;
        indices[iCursor++] = baseV + 1;
        indices[iCursor++] = baseV + 2;
        indices[iCursor++] = baseV + 2;
        indices[iCursor++] = baseV + 1;
        indices[iCursor++] = baseV + 3;
      }
    }

    geometry.setAttribute("position", new THREE.BufferAttribute(posA, 3));
    geometry.setAttribute("aPosB", new THREE.BufferAttribute(posB, 3));
    geometry.setAttribute("aEndFlag", new THREE.BufferAttribute(endFlag, 1));
    geometry.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  };

  const setStyle = (colorHex: number, nextOpacity: number, nextWidth: number) => {
    (material.uniforms.uColor!.value as THREE.Color).setHex(colorHex);
    material.uniforms.uOpacity!.value = nextOpacity;
    material.uniforms.uLineWidth!.value = nextWidth;
  };

  const setResolution = (widthCss: number, heightCss: number) => {
    (material.uniforms.uResolutionCss!.value as THREE.Vector2).set(widthCss, heightCss);
  };

  const dispose = () => {
    geometry.dispose();
    material.dispose();
  };

  return {
    mesh,
    material,
    setPolylines,
    setStyle,
    setResolution,
    dispose,
  };
}
