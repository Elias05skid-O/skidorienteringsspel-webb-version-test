// How the 3D world looks, beyond its shapes: the sky (the light scattered in the air, the sun, clouds with depth),
// the haze towards the sun, trees moving in the wind, glints in the snow, snow powder from the skis, and the
// picture's colour grading. Each is made to cost little: the clouds are a picture made once, and the grading is
// done as the world is drawn.
import * as THREE from '../vendor/three.min.js';

/** Seconds since the world was made: the wind and the clouds move with it. */
export const clock = { value: 0 };

/**
 * The sun's direction (towards it, normalized) for a place's sky: low in the south-west, as on a winter
 * afternoon in the golden hour (sunHeight: how high).
 */
export function sunDirection(sky) {
  return new THREE.Vector3(0.45, sky.sunHeight, 0.9).normalize();
}

/** Smooth value noise in fractal octaves (three), from 0 to 1, the same for the same place and seed. */
export function valueNoise(x, y, seed = 0) {
  const hash = (i, j) => {
    let h = (i * 374761393 + j * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const smooth = (px, py) => {
    const i = Math.floor(px);
    const j = Math.floor(py);
    let tx = px - i;
    let ty = py - j;
    tx = tx * tx * (3 - 2 * tx);
    ty = ty * ty * (3 - 2 * ty);
    const a = hash(i, j) + (hash(i + 1, j) - hash(i, j)) * tx;
    const b = hash(i, j + 1) + (hash(i + 1, j + 1) - hash(i, j + 1)) * tx;
    return a + (b - a) * ty;
  };
  return (smooth(x, y) * 0.57 + smooth(x * 2.03 + 5.2, y * 2.03 + 1.3) * 0.29 + smooth(x * 4.1 + 9.7, y * 4.1 + 3.1) * 0.14);
}

/**
 * The snow's surface: fine ripples blown by the wind and soft dimples, as normals from fractal noise (worked out
 * once, a picture that repeats every 6 m), on the ground's material: the low sun brings them out.
 */
export function snowSurface(material, widthMeters, heightMeters, keep) {
  const size = 256;
  const h = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Repeating: the noise on a torus (four corners mixed).
      const u = x / size;
      const v = y / size;
      const n = (px, py) => valueNoise(px, py, 7) * 0.7 + Math.sin((px + valueNoise(px * 0.5, py * 0.5, 8) * 3) * 6.2) * 0.08;
      const s = 8;
      h[y * size + x] = n(u * s, v * s) * (1 - u) * (1 - v) + n((u - 1) * s, v * s) * u * (1 - v)
        + n(u * s, (v - 1) * s) * (1 - u) * v + n((u - 1) * s, (v - 1) * s) * u * v;
    }
  }
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = (i, j) => h[((j + size) % size) * size + ((i + size) % size)];
      const dx = (at(x + 1, y) - at(x - 1, y)) * 6;
      const dy = (at(x, y + 1) - at(x, y - 1)) * 6;
      const l = Math.hypot(dx, dy, 1);
      const o = (y * size + x) * 4;
      data[o] = Math.round((-dx / l * 0.5 + 0.5) * 255);
      data[o + 1] = Math.round((dy / l * 0.5 + 0.5) * 255);
      data[o + 2] = Math.round((1 / l * 0.5 + 0.5) * 255);
      data[o + 3] = 255;
    }
  }
  const texture = keep(new THREE.DataTexture(data, size, size, THREE.RGBAFormat));
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(widthMeters / 6, heightMeters / 6);
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = 4;
  texture.needsUpdate = true;
  material.normalMap = texture;
  material.normalScale = new THREE.Vector2(0.9, 0.9);
}

/** How long a shadow is for each meter of height, in the place's sun (at most 4.5: a long winter shadow). */
export function shadowLength(sky) {
  const sun = sunDirection(sky);
  return Math.min(4.5, Math.hypot(sun.x, sun.z) / Math.max(0.05, sun.y));
}

/** A strip across (x from -1 to 1) and along (z from 0 to 1), in 8 steps, for a shadow laid on the ground. */
export function shadowStrip(keep) {
  const g = new THREE.PlaneGeometry(2, 1, 1, 8);
  g.rotateX(-Math.PI / 2);
  g.translate(0, 0, 0.5);
  return keep ? keep(g) : g;
}

/**
 * A shadow on the snow, from the low sun, laid along the ground (the heights from ground3d): for each instance
 * (its place and height from the instance's matrix) a shape: a spruce's long cone, a pine's trunk and crown, or
 * a person; and round the foot a soft dark ring where it meets the snow (contact). Drawn by taking the darker of
 * the shadow and what is there (MIN), so shadows over each other are no darker than one, as real ones; fading
 * out further off.
 */
export function treeShadowMaterial(kind, ground3d, sky) {
  const sun = sunDirection(sky);
  const along = new THREE.Vector2(-sun.x, -sun.z).normalize();
  const shape = { spruce: 0, pine: 1, person: 2 }[kind] ?? 0;
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    toneMapped: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendEquation: THREE.MinEquation,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
    uniforms: {
      heightMap: { value: ground3d.heightMap },
      grid: { value: new THREE.Vector3(ground3d.columns, ground3d.rows, ground3d.stepMeters) },
      along: { value: along },
      reach: { value: shadowLength(sky) },
      shade: { value: new THREE.Color(0.6, 0.67, 0.84) },
    },
    defines: { SHAPE: shape },
    vertexShader: `uniform sampler2D heightMap; uniform vec3 grid; uniform vec2 along; uniform float reach;
      varying vec2 vAt; varying float vSize; varying float vFar;
      float groundAt(vec2 xz) {
        vec2 g = clamp(xz / grid.z, vec2(0.0), grid.xy - 1.001);
        ivec2 i = ivec2(floor(g)); vec2 t = fract(g);
        float a = texelFetch(heightMap, i, 0).r; float b = texelFetch(heightMap, i + ivec2(1, 0), 0).r;
        float c = texelFetch(heightMap, i + ivec2(0, 1), 0).r; float d = texelFetch(heightMap, i + ivec2(1, 1), 0).r;
        return mix(mix(a, b, t.x), mix(c, d, t.x), t.y);
      }
      void main() {
        vec3 foot = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
        float size = length(vec3(instanceMatrix[1][0], instanceMatrix[1][1], instanceMatrix[1][2]));
        float wide = SHAPE == 2 ? 0.45 : size * (SHAPE == 1 ? 0.13 : 0.24);
        float len = size * reach;
        float a = -wide * 0.7 + position.z * (len + wide * 1.4);
        float c = position.x * wide * 1.2;
        vec2 across = vec2(-along.y, along.x);
        vec2 xz = foot.xz + along * a + across * c;
        vAt = vec2(a / len, c);
        vSize = size;
        vec4 world = vec4(xz.x, groundAt(xz) + 0.07, xz.y, 1.0);
        vec4 view = viewMatrix * world;
        vFar = -view.z;
        gl_Position = projectionMatrix * view;
      }`,
    fragmentShader: `uniform vec3 shade; uniform float reach; varying vec2 vAt; varying float vSize; varying float vFar;
      void main() {
        float v = vAt.x;
        float c = abs(vAt.y);
        float a = 0.0;
        if (SHAPE == 0) {
          float r = vSize * 0.22 * (1.0 - v);
          a = (v > 0.0 && v < 1.0) ? 1.0 - smoothstep(r * 0.6, r, c) : 0.0;
        } else if (SHAPE == 1) {
          float trunk = (v > 0.0 && v < 0.6) ? 1.0 - smoothstep(0.08, 0.2, c) : 0.0;
          vec2 e = vec2((v - 0.8) / 0.22, c / (vSize * 0.1));
          a = max(trunk * 0.8, 1.0 - smoothstep(0.6, 1.0, length(e)));
        } else {
          float body = (v > 0.0 && v < 0.85) ? 1.0 - smoothstep(0.12, 0.26, c * (1.0 + v * 0.3)) : 0.0;
          vec2 e = vec2((v - 0.92) / 0.07, c / 0.13);
          a = max(body, 1.0 - smoothstep(0.7, 1.0, length(e)));
        }
        // Where it meets the snow, a little darker round its foot.
        float foot = 1.0 - smoothstep(0.0, 1.0, length(vec2(v * vSize * reach, c)) / (SHAPE == 2 ? 0.5 : 1.4));
        float strength = mix(0.85, 1.0, foot) * (1.0 - smoothstep(70.0, 105.0, vFar));
        a = max(a * 0.85, foot * 0.9) * strength;
        if (a < 0.01) discard;
        gl_FragColor = vec4(mix(vec3(1.0), shade, a), 1.0);
      }`,
  });
}

/**
 * Now and then snow falls from a tree near by: a load slides off the branches and comes down as a cloud of
 * powder that drifts in the wind and settles. In the world, near the skier.
 */
export class TreeSnow {
  constructor(count = 400) {
    this.count = count;
    this.positions = new Float32Array(count * 3);
    this.velocity = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.alpha = new Float32Array(count);
    this.next = 0;
    this.wait = 2 + Math.random() * 3;
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      vertexShader: `attribute float alpha; varying float vAlpha;
        void main() { vAlpha = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(0.35 * 900.0 / -mv.z, 1.0, 64.0); }`,
      fragmentShader: `varying float vAlpha;
        void main() { vec2 d = gl_PointCoord - 0.5; float r = dot(d, d); if (r > 0.25) discard;
          gl_FragColor = vec4(vec3(0.95, 0.96, 1.0), vAlpha * (1.0 - r * 4.0));
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
  }

  /** Each frame: now and then a tree (treeNear) lets its snow go; what falls drifts down. */
  update(seconds, treeNear, wind = 0.6) {
    this.wait -= seconds;
    if (this.wait <= 0) {
      this.wait = 3 + Math.random() * 6;
      const tree = treeNear?.();
      if (tree) {
        const top = tree.y + tree.size * (0.45 + Math.random() * 0.4);
        const n = 50 + Math.floor(Math.random() * 40);
        const delay = Math.random() * 0.2;
        for (let k = 0; k < n; k++) {
          const i = this.next;
          this.next = (this.next + 1) % this.count;
          const angle = Math.random() * Math.PI * 2;
          const r = Math.random() * tree.size * 0.15;
          this.positions.set([tree.x + Math.cos(angle) * r, top - Math.random() * 1.5, tree.z + Math.sin(angle) * r], i * 3);
          this.velocity.set([(Math.random() - 0.5) * 0.6, -Math.random() * 1.5, (Math.random() - 0.5) * 0.6], i * 3);
          this.life[i] = 2.5 + Math.random() * 2 + delay;
        }
      }
    }
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.life[i] -= seconds;
      const o = i * 3;
      // Falling, slowed by the air (the powder hangs), drifting with the wind.
      this.velocity[o + 1] = Math.max(-3, this.velocity[o + 1] - 3 * seconds) * (1 - seconds * 1.2);
      this.velocity[o] += (wind * 0.5 - this.velocity[o]) * seconds * 0.8;
      this.positions[o] += this.velocity[o] * seconds;
      this.positions[o + 1] += this.velocity[o + 1] * seconds;
      this.positions[o + 2] += this.velocity[o + 2] * seconds;
      this.alpha[i] = Math.min(1, this.life[i] * 0.6) * 0.5;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.alpha.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/** A colour from sRGB numbers (0–1) to the linear ones the shaders and vertex colours work in. */
export function linear([r, g, b]) {
  const f = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
  return [f(r), f(g), f(b)];
}

const NOISE = `
  float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
  float noise2(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash12(i), hash12(i + vec2(1.0, 0.0)), f.x), mix(hash12(i + vec2(0.0, 1.0)), hash12(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) { float s = 0.0; float a = 0.5; for (int k = 0; k < 4; k++) { s += a * noise2(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
`;

/**
 * The sky: blue deepening upwards, lighter at the horizon, the air brighter and warmer towards the sun (the light
 * scattered: Rayleigh round the sky, Mie as a glow round the sun), the sun's disc, and clouds in a layer high
 * up, marched through in a few steps so they have depth, lit from the sun's side and darker underneath.
 */
export function skyDome(sky, radius) {
  const sun = sunDirection(sky);
  const geometry = new THREE.SphereGeometry(radius, 32, 16);
  const material = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      top: { value: new THREE.Color(sky.top) },
      horizon: { value: new THREE.Color(sky.horizon) },
      sunColor: { value: new THREE.Color(sky.sun) },
      sunDir: { value: sun },
      clouds: { value: cloudPicture(sky.clouds ?? 0.5, sun) },
      time: clock,
    },
    vertexShader: `varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 sunColor; uniform vec3 sunDir; uniform sampler2D clouds;
      uniform float time; varying vec3 vDir;
      void main() {
        vec3 dir = normalize(vDir);
        float h = max(dir.y, 0.0);
        float mu = dot(dir, sunDir);
        // The air: Rayleigh (more blue overhead, white at the horizon) and Mie (a glow round the sun).
        vec3 col = mix(horizon, top, pow(clamp(h * 1.6, 0.0, 1.0), 0.65));
        col *= 0.92 + 0.12 * (1.0 + mu * mu) * 0.5;
        float g = 0.8;
        float mie = (1.0 - g * g) / pow(1.0 + g * g - 2.0 * g * mu, 1.5);
        col += sunColor * mie * 0.018 * (1.0 - 0.6 * h);
        col += sunColor * pow(max(mu, 0.0), 8.0) * 0.22 * (1.0 - h);
        // The sun.
        col += sunColor * smoothstep(0.99955, 0.99985, mu) * 6.0;
        // Clouds: two layers of the cloud picture (cloudPicture), the lower one a little faster, so they have depth.
        if (dir.y > 0.015) {
          vec2 flat_ = dir.xz / dir.y;
          vec4 high = texture2D(clouds, flat_ * 0.16 + vec2(time * 0.0012, time * 0.0005));
          vec4 low = texture2D(clouds, flat_ * 0.11 + vec2(0.37, 0.61) + vec2(time * 0.002, time * 0.0008));
          vec3 sunlit = vec3(1.0, 0.99, 0.97) + sunColor * 0.25 * max(mu, 0.0);
          vec3 shade = vec3(0.6, 0.64, 0.72);
          float fade = smoothstep(0.015, 0.25, dir.y);
          col = mix(col, mix(shade, sunlit, high.r), high.a * fade * 0.85);
          col = mix(col, mix(shade, sunlit, low.r), low.a * fade);
        }
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const dome = new THREE.Mesh(geometry, material);
  dome.renderOrder = -1;
  dome.frustumCulled = false;
  return dome;
}

/**
 * The clouds, worked out once: a picture that repeats, alpha how thick the cloud is, red how lit it is (thick
 * cloud, and the side away from the sun, darker), from noise in a few octaves: the depth of a cloud, at no cost
 * while drawing.
 */
function cloudPicture(cover, sun) {
  const size = 256;
  const cells = (n) => {
    const v = new Float32Array(n * n);
    for (let i = 0; i < v.length; i++) v[i] = Math.random();
    return v;
  };
  const octaves = [8, 16, 32, 64].map((n) => ({ n, v: cells(n) }));
  const sample = ({ n, v }, x, y) => {
    const fx = x * n; const fy = y * n;
    const x0 = Math.floor(fx); const y0 = Math.floor(fy);
    let tx = fx - x0; let ty = fy - y0;
    tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    const at = (i, j) => v[((j % n + n) % n) * n + ((i % n + n) % n)];
    const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * tx;
    const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * tx;
    return top + (bottom - top) * ty;
  };
  const density = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let s = 0; let a = 0.5;
      for (const o of octaves) { s += a * sample(o, x / size, y / size); a *= 0.5; }
      density[y * size + x] = Math.max(0, Math.min(1, (s - (1 - cover) * 0.75 - 0.12) * 3.2));
    }
  }
  const data = new Uint8Array(size * size * 4);
  const sx = Math.round(sun.x * 6);
  const sz = Math.round(sun.z * 6);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = density[y * size + x];
      // Lit: less cloud between this point and the sun.
      const towards = density[((y + sz + size) % size) * size + ((x + sx + size) % size)];
      const lit = Math.max(0.2, Math.min(1, 0.95 - towards * 0.7 - d * 0.15));
      const o = (y * size + x) * 4;
      data[o] = Math.round(lit * 255);
      data[o + 3] = Math.round(Math.pow(d, 0.8) * 255);
    }
  }
  const texture = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.magFilter = THREE.LinearFilter;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/**
 * The haze: three's fog, but a little warmer and brighter looking towards the sun, as the air is (the same glow
 * as the sky's, so the far forest goes over into the sky). Sets three's fog shader parts, for the place's sun.
 */
export function hazeTowardsSun(sky) {
  const sun = sunDirection(sky);
  const c = new THREE.Color(sky.sun);
  const v = (x) => x.toFixed(4);
  const chunks = THREE.ShaderChunk;
  if (!chunks.__plainFog) {
    chunks.__plainFog = {
      pv: chunks.fog_pars_vertex, v: chunks.fog_vertex, pf: chunks.fog_pars_fragment, f: chunks.fog_fragment,
    };
  }
  const plain = chunks.__plainFog;
  chunks.fog_pars_vertex = plain.pv + '\n#ifdef USE_FOG\nvarying vec3 vFogView;\n#endif\n';
  chunks.fog_vertex = plain.v + '\n#ifdef USE_FOG\nvFogView = mvPosition.xyz;\n#endif\n';
  chunks.fog_pars_fragment = plain.pf + '\n#ifdef USE_FOG\nvarying vec3 vFogView;\n#endif\n';
  chunks.fog_fragment = `#ifdef USE_FOG
    #ifdef FOG_EXP2
      float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
    #else
      float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
    #endif
    vec3 fogWorldDir = normalize( ( vec4( vFogView, 0.0 ) * viewMatrix ).xyz );
    float fogSun = max( dot( fogWorldDir, vec3( ${v(sun.x)}, ${v(sun.y)}, ${v(sun.z)} ) ), 0.0 );
    vec3 hazeColor = fogColor + vec3( ${v(c.r)}, ${v(c.g)}, ${v(c.b)} ) * pow( fogSun, 8.0 ) * 0.22;
    gl_FragColor.rgb = mix( gl_FragColor.rgb, hazeColor, fogFactor );
  #endif`;
}

/**
 * The trees move in the wind: the higher on the tree, the more, each tree a little out of step with the next
 * (by where it stands); and each tree a little lighter or darker than the next. For the trees' material.
 */
/**
 * Trees nearer than this (m) are drawn in full, with their branches; those further off simple and solid (see
 * windInTrees and the forest's squares in world.js).
 */
export const TREE_DETAIL_METERS = 45;

export function windInTrees(material, only = '') {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.time = clock;
    shader.vertexShader = 'uniform float time;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        vec3 treeAt = vec3(instanceMatrix[3][0], instanceMatrix[3][1], instanceMatrix[3][2]);
      #else
        vec3 treeAt = vec3(0.0);
      #endif
      float bend = max(0.0, position.y - 0.2);
      bend *= bend;
      float phase = time * 1.1 + treeAt.x * 0.045 + treeAt.z * 0.06;
      float gust = 0.6 + 0.4 * sin(time * 0.23 + treeAt.x * 0.01);
      transformed.x += (sin(phase) + 0.35 * sin(phase * 2.7 + 1.3)) * 0.022 * bend * gust;
      transformed.z += cos(phase * 0.83) * 0.016 * bend * gust;
      #ifdef USE_COLOR
        float shade = fract(sin(dot(treeAt.xz, vec2(12.9898, 78.233))) * 43758.5453);
        vColor.rgb *= mix(vec3(0.8, 0.84, 0.8), vec3(1.12, 1.1, 1.04), shade);
      #endif
      ${only ? `
      // Only the trees ${only === 'near' ? 'within' : 'beyond'} TREE_DETAIL_METERS: the others are drawn as nothing
      // (their triangles have no size; nothing of them reaches the screen), the other kind of tree draws them.
      float away = distance((modelMatrix * vec4(treeAt, 1.0)).xz, cameraPosition.xz);
      if (away ${only === 'near' ? '>' : '<'} ${TREE_DETAIL_METERS.toFixed(1)}) transformed = vec3(0.0);` : ''}`);
  };
  material.customProgramCacheKey = () => 'wind-in-trees' + only;
}

/**
 * Snow as it is: matt, a little sheen against the sun (PBR, rough), and here and there a crystal that glints as
 * one moves, near by. For the ground's and the trails' materials (MeshStandardMaterial).
 */
export function glintingSnow(material) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'varying vec3 vSnowAt;\n' + shader.vertexShader.replace('#include <worldpos_vertex>',
      `#include <worldpos_vertex>
      vSnowAt = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    shader.fragmentShader = 'varying vec3 vSnowAt;\n' + NOISE + shader.fragmentShader.replace('#include <opaque_fragment>',
      `{
        vec3 toEye = cameraPosition - vSnowAt;
        float far = length(toEye);
        if (far < 30.0) {
          vec2 cell = floor(vSnowAt.xz * 22.0);
          vec3 look = toEye / far;
          float sparkle = hash12(cell + floor(look.xz * 40.0) * 7.31);
          float on = smoothstep(0.985, 1.0, sparkle) * (1.0 - far / 30.0);
          outgoingLight += vec3(1.6, 1.65, 1.75) * on;
        }
      }
      #include <opaque_fragment>`);
  };
  material.customProgramCacheKey = () => 'glinting-snow';
}

/**
 * Snow powder: fine snow thrown up from the skis, more at speed and when braking (the snowplough sprays it), in
 * the eyes' space (with the skis), drifting back and falling.
 */
export class SnowPowder {
  constructor(count = 420) {
    this.count = count;
    this.positions = new Float32Array(count * 3);
    this.velocity = new Float32Array(count * 3);
    this.life = new Float32Array(count);
    this.alpha = new Float32Array(count);
    this.next = 0;
    this.debt = 0;
    this.geometry = new THREE.BufferGeometry();
    this.geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    this.geometry.setAttribute('alpha', new THREE.BufferAttribute(this.alpha, 1));
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      vertexShader: `attribute float alpha; varying float vAlpha;
        void main() { vAlpha = alpha; vec4 mv = modelViewMatrix * vec4(position, 1.0); gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(0.03 * 900.0 / -mv.z, 1.0, 22.0); }`,
      fragmentShader: `varying float vAlpha;
        void main() { vec2 d = gl_PointCoord - 0.5; float r = dot(d, d); if (r > 0.25) discard;
          gl_FragColor = vec4(vec3(0.94, 0.96, 1.0), vAlpha * (1.0 - r * 4.0));
          #include <colorspace_fragment>
        }`,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
  }

  /** Throws up powder from under the skis (`feet`, the eyes' space) and moves what is in the air. */
  update(seconds, { speedKmh = 0, braking = false, feetY = -1.0, feetZ = -2.4 }) {
    const speed = speedKmh / 3.6;
    // Braking (the snowplough), the skis' edges throw up a spray of snow.
    this.debt += seconds * (speed > 1 ? speed * 9 + (braking ? 90 + speed * 25 : 0) : 0);
    while (this.debt >= 1) {
      this.debt -= 1;
      const i = this.next;
      this.next = (this.next + 1) % this.count;
      const side = Math.random() < 0.5 ? -1 : 1;
      // From under the skis (in the eyes' space, where the skis are drawn); braking, from their edges, thrown
      // out to the sides and ahead (the snowplough pushes the snow before it).
      this.positions.set([side * (0.15 + Math.random() * 0.35), feetY + 0.02, feetZ + Math.random() * 1.1], i * 3);
      const kick = braking ? 1.8 : 0.6;
      this.velocity.set([side * (0.3 + Math.random()) * kick, 0.4 + Math.random() * kick,
        braking ? -speed * (0.05 + Math.random() * 0.15) : speed * (0.25 + Math.random() * 0.25)], i * 3);
      this.life[i] = 0.5 + Math.random() * 0.5;
    }
    for (let i = 0; i < this.count; i++) {
      if (this.life[i] <= 0) { this.alpha[i] = 0; continue; }
      this.life[i] -= seconds;
      const o = i * 3;
      this.velocity[o + 1] -= 2.5 * seconds;
      for (let k = 0; k < 3; k++) {
        this.velocity[o + k] *= 1 - Math.min(1, seconds * 2.5);
        this.positions[o + k] += this.velocity[o + k] * seconds;
      }
      this.alpha[i] = Math.max(0, Math.min(1, this.life[i] * 2)) * 0.6;
    }
    this.geometry.attributes.position.needsUpdate = true;
    this.geometry.attributes.alpha.needsUpdate = true;
  }

  dispose() {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Colour grading, in linear light (GLSL): a soft shoulder for the brightest snow, a little more colour, cool
 * shadows and warm light, a touch more contrast. The world is drawn through it (three's custom tone mapping), so
 * it costs nothing more.
 */
const GRADE = `
  vec3 gradeColor(vec3 c) {
    // A film's curve (toe and shoulder): the darks a little lifted and soft, the brightest snow rolled off
    // gently, not clipped.
    c = max(c, 0.0);
    vec3 x = c * 1.08;
    c = (x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14);
    c = c * 1.07;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    // Golden hour on film: warm light, cool blue shadows (split toning), a little more colour.
    c = mix(vec3(l), c, 1.1);
    c *= mix(vec3(0.9, 0.97, 1.1), vec3(1.05, 1.0, 0.93), smoothstep(0.08, 0.7, l));
    // The blacks never quite black, as on film.
    c = c * 0.97 + vec3(0.012, 0.014, 0.02);
    return clamp(c, 0.0, 1.0);
  }
`;

/** Draws the world through the grading (GRADE): call once the renderer is made. */
export function gradeColours(renderer) {
  const chunks = THREE.ShaderChunk;
  chunks.__plainToneMapping ??= chunks.tonemapping_pars_fragment;
  chunks.tonemapping_pars_fragment = chunks.__plainToneMapping.replace(
    /vec3 CustomToneMapping\( vec3 color \) \{[^}]*\}/,
    GRADE + '\nvec3 CustomToneMapping( vec3 color ) { return gradeColor( color * toneMappingExposure ); }');
  renderer.toneMapping = THREE.CustomToneMapping;
  renderer.toneMappingExposure = 1.1;
}

/**
 * A box with rounded edges and corners (radius r), as made things are: their edges catch the light. Centred on
 * its middle, w across, h up, d deep. Few segments: a few hundred triangles at most.
 */
export function roundedBox(w, h, d, r) {
  r = Math.min(r, w / 2 - 0.001, h / 2 - 0.001, d / 2 - 0.001);
  const shape = new THREE.Shape();
  const x = -w / 2 + r;
  const y = -h / 2 + r;
  const iw = w - 2 * r;
  const ih = h - 2 * r;
  shape.moveTo(x, y - r);
  shape.lineTo(x + iw, y - r);
  shape.quadraticCurveTo(x + iw + r, y - r, x + iw + r, y);
  shape.lineTo(x + iw + r, y + ih);
  shape.quadraticCurveTo(x + iw + r, y + ih + r, x + iw, y + ih + r);
  shape.lineTo(x, y + ih + r);
  shape.quadraticCurveTo(x - r, y + ih + r, x - r, y + ih);
  shape.lineTo(x - r, y);
  shape.quadraticCurveTo(x - r, y - r, x, y - r);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.0001, d - 2 * r), bevelEnabled: true, bevelThickness: r, bevelSize: 0, bevelSegments: 2,
    curveSegments: 3,
  });
  g.center();
  g.computeVertexNormals();
  return g;
}

/** Materials for made things: painted metal, aluminium, black plastic (PBR: how rough, how metallic). */
export function madeMaterials(keep) {
  return {
    aluminium: keep(new THREE.MeshStandardMaterial({ color: 0xc4c9cf, roughness: 0.35, metalness: 0.8 })),
    darkMetal: keep(new THREE.MeshStandardMaterial({ color: 0x2a2e34, roughness: 0.45, metalness: 0.6 })),
    plastic: keep(new THREE.MeshStandardMaterial({ color: 0x1c1f24, roughness: 0.6, metalness: 0 })),
    white: keep(new THREE.MeshStandardMaterial({ color: 0xf1f1ef, roughness: 0.5, metalness: 0 })),
    orange: keep(new THREE.MeshStandardMaterial({ color: 0xf07a12, roughness: 0.45, metalness: 0 })),
  };
}

/**
 * The trees' picture (one texture for all of them), painted once: a spruce branch (a twig with side twigs, dense
 * with short dark needles, snow lying along its top), a pine's tuft of longer, lighter needles, a patch of bark,
 * and, for trees far off, a whole spruce and a whole pine seen from the side (painted from the same branches).
 * Where each is: ATLAS (u0, v0, u1, v1 in the texture, v up).
 */
export const ATLAS = {
  spruceBranch: [0, 0.5, 0.5, 1],
  pineTuft: [0.5, 0.5, 0.75, 1],
  bark: [0.78, 0.55, 0.82, 0.6],
  pineBark: [0.88, 0.55, 0.92, 0.6],
  spruceFar: [0, 0, 0.5, 0.5],
  pineFar: [0.5, 0, 1, 0.5],
};

export function treeAtlas() {
  const size = 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d');
  let seed = 4242;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const needle = (shade) => {
    const l = 20 + shade * 14;
    return `hsl(${128 + random() * 18}, ${30 + random() * 18}%, ${l + random() * 8}%)`;
  };
  // A spruce branch, its base at the left, its tip at the right, in a box w × h at (x, y).
  const spruceBranch = (ctx, x, y, w, h) => {
    const mid = y + h / 2;
    // The branch's body first, solid (so it stays whole when the picture is made small far off): each side
    // twig a thick stroke of dark green, out and forward, and the branch itself.
    ctx.lineCap = 'round';
    for (let k = 0; k < 15; k++) {
      const t = 0.08 + (k / 15) * 0.86;
      const bx = x + t * w;
      const reach = h * 0.4 * (1 - t * 0.55);
      for (const side of [-1, 1]) {
        ctx.strokeStyle = side < 0 ? '#36583a' : '#294a30';
        ctx.lineWidth = h * 0.13 * (1 - t * 0.5);
        ctx.beginPath();
        ctx.moveTo(bx, mid);
        ctx.lineTo(bx + reach * 0.75, mid + side * reach);
        ctx.stroke();
      }
    }
    ctx.strokeStyle = '#2e4f34';
    ctx.lineWidth = h * 0.2;
    ctx.beginPath();
    ctx.moveTo(x + w * 0.04, mid);
    ctx.lineTo(x + w * 0.96, mid);
    ctx.stroke();
    ctx.lineCap = 'butt';
    // Side twigs, forward along the branch, each thick with needles.
    for (let k = 0; k < 15; k++) {
      const t = 0.08 + (k / 15) * 0.86;
      const bx = x + t * w;
      const reach = h * 0.46 * (1 - t * 0.55);
      for (const side of [-1, 1]) {
        const ex = bx + reach * 0.75;
        const ey = mid + side * reach;
        for (let n = 0; n < 26; n++) {
          const s = n / 26;
          const px = bx + (ex - bx) * s;
          const py = mid + (ey - mid) * s;
          ctx.strokeStyle = needle(side < 0 ? 0.6 : 0.2);
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          const a = Math.atan2(ey - mid, ex - bx) + (random() - 0.5) * 2.2;
          const l = 5 + random() * 6;
          ctx.moveTo(px, py);
          ctx.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l);
          ctx.stroke();
        }
      }
    }
    // Needles along the branch itself, and its tip.
    for (let n = 0; n < 220; n++) {
      const t = random();
      const px = x + t * w * 1.02;
      const py = mid + (random() - 0.5) * h * 0.16 * (1 - t * 0.5);
      ctx.strokeStyle = needle(0.4);
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      const a = (random() - 0.5) * Math.PI * 1.6;
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(a) * 7, py + Math.sin(a) * 7);
      ctx.stroke();
    }
    ctx.strokeStyle = '#4a3526';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x, mid);
    ctx.lineTo(x + w * 0.95, mid);
    ctx.stroke();
    // Snow along the top: a few soft drifts lying along the branch and its twigs, thick in the middle.
    for (let n = 0; n < 16; n++) {
      const t = 0.08 + random() * 0.75;
      const px = x + t * w;
      const py = mid + (random() - 0.5) * h * 0.3 * (1 - t * 0.6);
      const r = (10 + random() * 12) * (1 - t * 0.5);
      const glow = ctx.createRadialGradient(px, py, 0, px, py, r * 1.8);
      glow.addColorStop(0, 'rgba(250, 252, 255, 1)');
      glow.addColorStop(0.55, 'rgba(236, 242, 252, 0.95)');
      glow.addColorStop(1, 'rgba(236, 242, 252, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.ellipse(px, py, r * 1.8, r, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  // A pine's tuft: long, lighter needles out from a twig, in a soft round bunch, a little snow on it.
  const pineTuft = (ctx, cx, cy, r) => {
    for (let n = 0; n < 9; n++) {
      const a = random() * Math.PI * 2;
      const d = random() * r * 0.35;
      ctx.fillStyle = n % 2 ? '#34502c' : '#2a4426';
      ctx.beginPath();
      ctx.ellipse(cx + Math.cos(a) * d, cy + Math.sin(a) * d * 0.7, r * 0.45, r * 0.32, a, 0, Math.PI * 2);
      ctx.fill();
    }
    for (let n = 0; n < 420; n++) {
      const a = random() * Math.PI * 2;
      const d = Math.sqrt(random()) * r * 0.75;
      const px = cx + Math.cos(a) * d;
      const py = cy + Math.sin(a) * d * 0.7;
      ctx.strokeStyle = `hsl(${95 + random() * 20}, ${28 + random() * 15}%, ${22 + random() * 12}%)`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      const b = a + (random() - 0.5) * 0.8;
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(b) * 14, py + Math.sin(b) * 10);
      ctx.stroke();
    }
    for (let n = 0; n < 30; n++) {
      const px = cx + (random() - 0.5) * r;
      const py = cy - random() * r * 0.4;
      ctx.fillStyle = `rgba(245, 248, 255, ${0.7 + random() * 0.3})`;
      ctx.beginPath();
      ctx.ellipse(px, py, 8 + random() * 10, 5 + random() * 6, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  // Texture v is up: the canvas's top is v = 1.
  const at = ([u0, v0, u1, v1]) => [u0 * size, (1 - v1) * size, (u1 - u0) * size, (v1 - v0) * size];
  let [x, y, w, h] = at(ATLAS.spruceBranch);
  spruceBranch(g, x + 4, y + 20, w - 12, h - 40);
  [x, y, w, h] = at(ATLAS.pineTuft);
  pineTuft(g, x + w / 2, y + h / 2, w * 0.45);
  g.fillStyle = '#4b3a2d';
  [x, y, w, h] = at([0.76, 0.52, 0.84, 0.62]);
  g.fillRect(x, y, w, h);
  g.fillStyle = '#a2603a';
  [x, y, w, h] = at([0.86, 0.52, 0.94, 0.62]);
  g.fillRect(x, y, w, h);
  // A whole spruce, side on: the trunk, then branches drooping out each side, tier on tier, smaller upwards.
  const branchPicture = document.createElement('canvas');
  branchPicture.width = 512;
  branchPicture.height = 512;
  branchPicture.getContext('2d').drawImage(canvas, 0, 0, 512, 512, 0, 0, 512, 512);
  [x, y, w, h] = at(ATLAS.spruceFar);
  const cx = x + w / 2;
  g.fillStyle = '#3d2c20';
  g.fillRect(cx - 5, y + h * 0.1, 10, h * 0.9);
  const tiers = 13;
  for (let k = tiers - 1; k >= 0; k--) {
    const t = k / tiers;
    const ty = y + h * (0.94 - t * 0.9);
    const reach = w * 0.47 * Math.pow(1 - t, 0.95) + 8;
    for (const side of [-1, 1]) {
      g.save();
      g.translate(cx, ty);
      g.scale(side, 1);
      g.rotate(0.32 + random() * 0.12);
      g.drawImage(branchPicture, 0, 0, 512, 512, 0, -reach * 0.28, reach, reach * 0.56);
      g.restore();
    }
  }
  // A whole pine: a long bare trunk, orange higher up, and a round crown of tufts high up.
  [x, y, w, h] = at(ATLAS.pineFar);
  const px = x + w / 2;
  g.fillStyle = '#5a4030';
  g.fillRect(px - 6, y + h * 0.35, 12, h * 0.65);
  g.fillStyle = '#a2603a';
  g.fillRect(px - 5, y + h * 0.1, 10, h * 0.4);
  for (let n = 0; n < 22; n++) {
    const a = random() * Math.PI * 2;
    const d = Math.sqrt(random());
    pineTuft(g, px + Math.cos(a) * d * w * 0.24, y + h * 0.24 + Math.sin(a) * d * h * 0.17, w * 0.13);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}
