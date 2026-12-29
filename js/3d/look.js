// How the 3D world looks, beyond its shapes: the sky (the light scattered in the air, the sun, clouds with depth),
// the haze towards the sun, trees moving in the wind, glints in the snow, snow powder from the skis, and the
// picture's colour grading. Each is made to cost little: the clouds are a picture made once, and the grading is
// done as the world is drawn.
import * as THREE from '../vendor/three.min.js';

/**
 * Photographs (CC0, from Poly Haven: see CREDITS.md): the sky, a spruce's twigs, bark, the snow's surface. Loaded
 * once while the world is being built; until they have come, the painted ones stand in (so nothing waits for
 * them). The twigs' sheet: four twigs side by side, each in a 512-pixel cell, their base at the bottom.
 */
const PHOTO_FILES = {
  sky: 'sky.jpg', twigs: 'twigs.webp', barkSpruce: 'bark-spruce.jpg', barkPine: 'bark-pine.jpg',
  snowNormal: 'snow-normal.jpg', snowRough: 'snow-rough.jpg',
};
/** Where the sun is in the sky's photograph: across (0 to 1) and, the photograph's top half, its height. */
const SKY_PHOTO = { sunU: 0.6006, below: 0.546875 };
export const photos = {};
let photosLoading = null;

/** Loads the photographs (once); resolves with `photos` when all have come (those that fail are left out). */
export function loadPhotos() {
  photosLoading ??= Promise.all(Object.entries(PHOTO_FILES).map(([key, file]) => new Promise((done) => {
    const picture = new Image();
    picture.onload = () => (picture.decode ? picture.decode() : Promise.resolve()).catch(() => {})
      .then(() => { photos[key] = picture; done(); });
    picture.onerror = () => done();
    picture.src = new URL(`../../assets/3d/${file}`, import.meta.url).href;
  }))).then(() => photos);
  return photosLoading;
}

/** A photograph as a texture (colour: sRGB; data such as normals: linear). */
export function photoTexture(picture, { colour = true, repeat = true, mipmaps = true } = {}) {
  const texture = new THREE.Texture(picture);
  if (colour) texture.colorSpace = THREE.SRGBColorSpace;
  if (repeat) texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.generateMipmaps = mipmaps;
  texture.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  texture.anisotropy = 16;
  texture.needsUpdate = true;
  return texture;
}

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
  texture.anisotropy = 16;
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
        float strength = mix(0.85, 1.0, foot) * (1.0 - smoothstep(60.0, 85.0, vFar));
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
      // The sky's photograph (skyPhoto), turned so that its sun is where the place's sun is.
      photo: { value: PLACEHOLDER },
      photoOn: { value: 0 },
      photoTurn: { value: SKY_PHOTO.sunU - Math.atan2(sun.x, sun.z) / (Math.PI * 2) },
      photoBelow: { value: SKY_PHOTO.below },
    },
    vertexShader: `varying vec3 vDir;
      void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `uniform vec3 top; uniform vec3 horizon; uniform vec3 sunColor; uniform vec3 sunDir; uniform sampler2D clouds;
      uniform float time; uniform sampler2D photo; uniform float photoOn; uniform float photoTurn; uniform float photoBelow;
      varying vec3 vDir;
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
        // The photograph of the sky above some 5 degrees (below it the haze: the photograph's own horizon is
        // not this place's).
        float e = asin(clamp(dir.y, -1.0, 1.0));
        float photoShare = photoOn * smoothstep(0.08, 0.22, e);
        // Clouds: two layers of the cloud picture (cloudPicture), the lower one a little faster, so they have depth.
        if (dir.y > 0.015 && photoShare < 0.999) {
          vec2 flat_ = dir.xz / dir.y;
          vec4 high = texture2D(clouds, flat_ * 0.16 + vec2(time * 0.0012, time * 0.0005));
          vec4 low = texture2D(clouds, flat_ * 0.11 + vec2(0.37, 0.61) + vec2(time * 0.002, time * 0.0008));
          vec3 sunlit = vec3(1.0, 0.99, 0.97) + sunColor * 0.25 * max(mu, 0.0);
          vec3 shade = vec3(0.6, 0.64, 0.72);
          float fade = smoothstep(0.015, 0.25, dir.y);
          col = mix(col, mix(shade, sunlit, high.r), high.a * fade * 0.85);
          col = mix(col, mix(shade, sunlit, low.r), low.a * fade);
        }
        if (photoShare > 0.0) {
          vec2 at = vec2(fract(photoTurn + atan(dir.x, dir.z) / 6.2831853), 1.0 - (1.5707963 - e) / (photoBelow * 3.1415927));
          col = mix(col, texture2D(photo, at).rgb, photoShare);
        }
        // The sun.
        col += sunColor * smoothstep(0.99955, 0.99985, mu) * 6.0;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
  const dome = new THREE.Mesh(geometry, material);
  dome.renderOrder = -1;
  dome.frustumCulled = false;
  // When the photographs have come: the sky's photograph in.
  dome.usePhotos = (all) => {
    if (!all.sky) return;
    material.uniforms.photo.value = photoTexture(all.sky, { repeat: false, mipmaps: false });
    material.uniforms.photo.value.wrapS = THREE.RepeatWrapping;
    material.uniforms.photoOn.value = 1;
  };
  dome.disposePhoto = () => { if (material.uniforms.photo.value !== PLACEHOLDER) material.uniforms.photo.value.dispose(); };
  return dome;
}

const PLACEHOLDER = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
PLACEHOLDER.needsUpdate = true;

/**
 * The light from the sky round about, for made things (painted metal, plastic, gloves: three's physical
 * materials): the sky's photograph above, the snow below, made once into an environment (PMREM).
 */
export function skyLight(renderer, all, sky) {
  if (!all.sky) return null;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const g = canvas.getContext('2d');
  const snow = g.createLinearGradient(0, 128, 0, 256);
  snow.addColorStop(0, '#e8ecf2');
  snow.addColorStop(1, '#c9d2de');
  g.fillStyle = snow;
  g.fillRect(0, 0, 512, 256);
  g.drawImage(all.sky, 0, 0, 512, 256 * SKY_PHOTO.below);
  const picture = new THREE.CanvasTexture(canvas);
  picture.mapping = THREE.EquirectangularReflectionMapping;
  picture.colorSpace = THREE.SRGBColorSpace;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const target = pmrem.fromEquirectangular(picture);
  picture.dispose();
  pmrem.dispose();
  // Turned so the photograph's sun is where the place's sun is (three: u = atan(z, x) / 2pi + 0.5).
  const sun = sunDirection(sky);
  const turn = (SKY_PHOTO.sunU - 0.5) * Math.PI * 2 - Math.atan2(sun.z, sun.x);
  return { texture: target.texture, turn, dispose: () => target.dispose() };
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

export function windInTrees(material, only = '', { tiers = false } = {}) {
  material.onBeforeCompile = (shader) => {
    shader.uniforms.time = clock;
    if (tiers) {
      // The solid far trees: tiers of branches (dark beneath each, a little snow on its top) and a mottle of
      // needles, worked out on the tree's own surface: a few sums for each pixel, no picture.
      // (The angle round the tree worked out here, for each pixel: at the cone's tip it has none.)
      shader.fragmentShader = 'varying vec3 vTreeOn;\n' + shader.fragmentShader.replace('#include <color_fragment>',
        `#include <color_fragment>
        if (diffuseColor.g > diffuseColor.r * 1.15) {
          float x = atan(vTreeOn.z, vTreeOn.x + 1e-5);
          float y = vTreeOn.y;
          float f = fract(y * 11.0 + sin(x * 5.0) * 0.18 + sin(x * 13.0 + y * 7.0) * 0.12);
          diffuseColor.rgb *= mix(0.5, 1.08, smoothstep(0.0, 0.45, f));
          diffuseColor.rgb *= 0.86 + 0.14 * sin(x * 23.0 + y * 71.0) * sin(x * 7.0 - y * 43.0);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.78, 0.88), smoothstep(0.86, 0.97, f) * 0.5 * step(0.25, y));
        }`);
    }
    shader.vertexShader = (tiers ? 'varying vec3 vTreeOn;\n' : '') + 'uniform float time;\n' + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      ${tiers ? 'vTreeOn = position;' : ''}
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
  material.customProgramCacheKey = () => 'wind-in-trees' + only + (tiers ? '-tiers' : '');
}

/**
 * Snow as it is: matt, a little sheen against the sun (PBR, rough), and here and there a crystal that glints as
 * one moves, near by. For the ground's and the trails' materials (MeshStandardMaterial).
 */
export function glintingSnow(material) {
  // The sheen: how rough the snow is (a photograph of it, roughness), the sun's light off the smoother parts.
  material.userData.sheen = { rough: { value: PLACEHOLDER }, on: { value: 0 } };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.snowRough = material.userData.sheen.rough;
    shader.uniforms.sheenOn = material.userData.sheen.on;
    shader.vertexShader = 'varying vec3 vSnowAt;\n' + shader.vertexShader.replace('#include <worldpos_vertex>',
      `#include <worldpos_vertex>
      vSnowAt = (modelMatrix * vec4(transformed, 1.0)).xyz;`);
    shader.fragmentShader = 'varying vec3 vSnowAt;\nuniform sampler2D snowRough;\nuniform float sheenOn;\n' + NOISE + shader.fragmentShader.replace('#include <opaque_fragment>',
      `#if NUM_DIR_LIGHTS > 0
      // (Only near, where it shows: further off a pixel holds many bumps, the sheen evens out.)
      if (sheenOn > 0.5 && length(vViewPosition) < 70.0) {
        vec3 toSun = directionalLights[0].direction;
        vec3 half_ = normalize(toSun + normalize(vViewPosition));
        float rough = texture2D(snowRough, vSnowAt.xz / 3.0).r;
        float shine = pow(max(dot(normal, half_), 0.0), mix(90.0, 10.0, rough)) * (1.0 - rough);
        outgoingLight += directionalLights[0].color * shine * 0.1;
      }
      #endif
      {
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
  // Twice as fine as the trees are seen nearest (each branch card some 1.5 m across, 1024 pixels).
  const size = 2048;
  const k = size / 1024;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d');
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  // Painted now; painted again with the photographs of twigs and bark when they have come.
  let gone = false;
  texture.addEventListener('dispose', () => { gone = true; });
  if (!photos.twigs) {
    loadPhotos().then(() => {
      if (gone || !photos.twigs) return;
      g.clearRect(0, 0, size, size);
      paint();
      texture.needsUpdate = true;
    });
  }
  paint();
  return texture;

  function paint() {
  let seed = 4242;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  // A needle's colour: dark inside the branch (shade 0), lighter out at the twigs' tips, this year's growth (1).
  const needle = (shade) => {
    const l = 14 + shade * 20;
    return `hsl(${124 + random() * 22}, ${28 + random() * 20}%, ${l + random() * 7}%)`;
  };
  // A Norway spruce's branch, its base at the left, its tip at the right, in a box w × h at (x, y), seen from
  // above: side twigs out and forward in a comb, each with smaller twigs, all thick with short needles (dark
  // within, lighter at the tips), and snow lying on it in clumps along the twigs, shaded blue-grey beneath.
  const spruceBranch = (ctx, x, y, w, h) => {
    const mid = y + h / 2;
    const twigs = [];
    const count = 19;
    for (let n = 0; n < count; n++) {
      const t = 0.06 + (n / count) * 0.88;
      const reach = h * 0.44 * (1 - t * 0.6) * (0.85 + random() * 0.25);
      for (const side of [-1, 1]) {
        const angle = side * (0.75 + random() * 0.25);
        twigs.push({ bx: x + t * w, by: mid, angle, reach, t, side });
      }
    }
    const tipOf = (tw) => [tw.bx + Math.cos(tw.angle * 0.9) * tw.reach * 0.8, tw.by + Math.sin(tw.angle) * tw.reach];
    // The body, solid, so the branch stays whole when the picture is made small far off.
    ctx.lineCap = 'round';
    for (const tw of twigs) {
      const [ex, ey] = tipOf(tw);
      ctx.strokeStyle = tw.side < 0 ? '#2b4a31' : '#233f2a';
      ctx.lineWidth = h * 0.032 * (1 - tw.t * 0.5);
      ctx.beginPath();
      ctx.moveTo(tw.bx, tw.by);
      ctx.lineTo(tw.bx + (ex - tw.bx) * 0.85, tw.by + (ey - tw.by) * 0.85);
      ctx.stroke();
    }
    ctx.strokeStyle = '#25422b';
    ctx.lineWidth = h * 0.045;
    ctx.beginPath();
    ctx.moveTo(x + w * 0.03, mid);
    ctx.lineTo(x + w * 0.97, mid);
    ctx.stroke();
    // The needles: along each twig and its small side twigs, all round them, short and many.
    const needlesAlong = (x0, y0, x1, y1, number, shadeFrom, shadeTo) => {
      const a0 = Math.atan2(y1 - y0, x1 - x0);
      for (let n = 0; n < number; n++) {
        const s = n / number;
        const px = x0 + (x1 - x0) * s;
        const py = y0 + (y1 - y0) * s;
        const a = a0 + (random() < 0.5 ? -1 : 1) * (0.5 + random() * 0.9);
        const l = (5 + random() * 5) * k * (1 - s * 0.25);
        ctx.strokeStyle = needle(shadeFrom + (shadeTo - shadeFrom) * s);
        ctx.lineWidth = 1.5 * k;
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + Math.cos(a) * l, py + Math.sin(a) * l);
        ctx.stroke();
      }
    };
    ctx.lineCap = 'butt';
    if (photos.twigs) {
      // Photographed twigs: one out along each side twig, and three end to end along the branch; then a little
      // darker, as a spruce's green is in winter.
      const twig = (px, py, angle, length) => {
        const [cx, cy, cw, ch] = TWIG_CELLS[Math.floor(random() * TWIG_CELLS.length)];
        const s = length / ch;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(angle + Math.PI / 2);
        ctx.drawImage(photos.twigs, cx, cy, cw, ch, -cw * s / 2, -ch * s, cw * s, ch * s);
        ctx.restore();
      };
      for (let n = twigs.length - 1; n >= 0; n--) {
        const tw = twigs[n];
        twig(tw.bx, tw.by, tw.angle * 0.85 + (random() - 0.5) * 0.2, tw.reach * (1.05 + random() * 0.2));
      }
      for (const [t, l] of [[0.62, 0.4], [0.3, 0.42], [0, 0.42]]) twig(x + t * w, mid, (random() - 0.5) * 0.1, w * l);
      ctx.globalCompositeOperation = 'source-atop';
      ctx.fillStyle = 'rgba(12, 34, 22, 0.38)';
      ctx.fillRect(x - w * 0.1, y - h * 0.1, w * 1.2, h * 1.2);
      ctx.globalCompositeOperation = 'source-over';
    } else {
    for (const tw of twigs) {
      const [ex, ey] = tipOf(tw);
      // Small twigs off the twig, forward, each needled.
      for (let n = 0; n < 4; n++) {
        const s = 0.25 + n * 0.17;
        const sx = tw.bx + (ex - tw.bx) * s;
        const sy = tw.by + (ey - tw.by) * s;
        for (const side of [-1, 1]) {
          const a = Math.atan2(ey - tw.by, ex - tw.bx) + side * 0.7;
          const l = tw.reach * (0.32 - s * 0.15);
          needlesAlong(sx, sy, sx + Math.cos(a) * l, sy + Math.sin(a) * l, 22, 0.35, 0.95);
        }
      }
      needlesAlong(tw.bx, tw.by, ex, ey, 80, 0.1, 1);
    }
    needlesAlong(x, mid, x + w * 1.0, mid, 260, 0.05, 0.8);
    ctx.strokeStyle = '#4a3526';
    ctx.lineWidth = 3 * k;
    ctx.beginPath();
    ctx.moveTo(x, mid);
    ctx.lineTo(x + w * 0.93, mid);
    ctx.stroke();
    }
    // Snow: clumps lying along the twigs (several small rounded lumps together, long the way the twig goes),
    // white on top, blue-grey at their lower edge, thicker near the trunk; and a few flakes caught in needles.
    // One clump: an uneven outline (soft lumps), long the way the twig goes; the blue-grey shade a little below
    // it, then the white.
    const clump = (cx, cy, along, length, thick) => {
      const ux = Math.cos(along);
      const uy = Math.sin(along);
      if (photos.twigs) {
        // On the photographed twigs: snow caught in the needles, many small flakes and lumps, thick in the
        // middle and thinning out, a few blue-grey ones underneath for shade.
        for (const [fill, count, shift] of [['rgba(170, 186, 212, 0.8)', 0.35, 0.3], ['rgba(248, 250, 255, 0.95)', 1, 0]]) {
          ctx.fillStyle = fill;
          const number = Math.round(length * thick / (k * k) * 0.55 * count) + 6;
          for (let n = 0; n < number; n++) {
            const s = (random() + random() - 1) * 0.6;
            const c = (random() + random() - 1) * 0.9;
            const r = (1.2 + random() * 2.6) * k * (1 - Math.abs(s) * 0.8);
            ctx.beginPath();
            ctx.arc(cx + ux * s * length - uy * c * thick, cy + uy * s * length + ux * c * thick + shift * thick, r, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        return;
      }
      const points = 28;
      // (Soft lumps: each point's bulge the mean of a few random ones round it.)
      const raw = [...Array(points)].map(() => random());
      const bumps = raw.map((_, n) => 0.72 + 0.42 * (raw[n] + raw[(n + 1) % points] + raw[(n + points - 1) % points]) / 3);
      const layers = photos.twigs
        ? [['rgba(236, 242, 252, 0.35)', 0, 1.25], ['rgba(176, 192, 218, 0.75)', 0.25, 1], ['rgba(246, 249, 255, 0.95)', 0, 0.92]]
        : [['rgba(156, 174, 204, 0.9)', 0.3, 1], ['rgba(247, 250, 255, 1)', 0, 1]];
      for (const [fill, shift, grow] of layers) {
        ctx.fillStyle = fill;
        ctx.beginPath();
        for (let n = 0; n < points; n++) {
          const a = (n / points) * Math.PI * 2;
          const r = bumps[n];
          const along2 = Math.cos(a) * length / 2 * r * grow;
          const across = Math.sin(a) * thick * r * grow * (1 - Math.abs(Math.cos(a)) * 0.3);
          const px = cx + ux * along2 - uy * across;
          const py = cy + uy * along2 + ux * across + shift * thick;
          if (n === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
      }
    };
    for (const tw of twigs) {
      if (random() < (photos.twigs ? 0.55 : 0.45)) continue;
      const [ex, ey] = tipOf(tw);
      const s = 0.15 + random() * 0.4;
      const along = Math.atan2(ey - tw.by, ex - tw.bx);
      const length = tw.reach * (0.22 + random() * 0.2) * (photos.twigs ? 0.7 : 1);
      clump(tw.bx + (ex - tw.bx) * (s + 0.2), tw.by + (ey - tw.by) * (s + 0.2), along, length,
        length * (0.22 + random() * 0.12));
    }
    for (let n = 0; n < 5; n++) {
      const t = 0.1 + random() * 0.6;
      const length = w * (0.05 + random() * 0.04);
      clump(x + t * w, mid, 0, length, length * 0.28);
    }
    // Flakes caught in the needles, only on the twigs (not out in the air beside them).
    for (const tw of twigs) {
      const [ex, ey] = tipOf(tw);
      for (let n = 0; n < 6; n++) {
        const s = random();
        ctx.fillStyle = `rgba(240, 245, 255, ${0.55 + random() * 0.45})`;
        ctx.beginPath();
        ctx.arc(tw.bx + (ex - tw.bx) * s + (random() - 0.5) * 8 * k, tw.by + (ey - tw.by) * s + (random() - 0.5) * 8 * k,
          (1 + random() * 1.5) * k, 0, Math.PI * 2);
        ctx.fill();
      }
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
    for (let n = 0; n < 700; n++) {
      const a = random() * Math.PI * 2;
      const d = Math.sqrt(random()) * r * 0.75;
      const px = cx + Math.cos(a) * d;
      const py = cy + Math.sin(a) * d * 0.7;
      ctx.strokeStyle = `hsl(${95 + random() * 20}, ${28 + random() * 15}%, ${22 + random() * 12}%)`;
      ctx.lineWidth = 1.6 * k;
      ctx.beginPath();
      const b = a + (random() - 0.5) * 0.8;
      ctx.moveTo(px, py);
      ctx.lineTo(px + Math.cos(b) * 14 * k, py + Math.sin(b) * 10 * k);
      ctx.stroke();
    }
    for (let n = 0; n < 30; n++) {
      const px = cx + (random() - 0.5) * r;
      const py = cy - random() * r * 0.4;
      ctx.fillStyle = `rgba(245, 248, 255, ${0.7 + random() * 0.3})`;
      ctx.beginPath();
      ctx.ellipse(px, py, (8 + random() * 10) * k, (5 + random() * 6) * k, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  // Texture v is up: the canvas's top is v = 1.
  const at = ([u0, v0, u1, v1]) => [u0 * size, (1 - v1) * size, (u1 - u0) * size, (v1 - v0) * size];
  let [x, y, w, h] = at(ATLAS.spruceBranch);
  spruceBranch(g, x + 4 * k, y + 20 * k, w - 12 * k, h - 40 * k);
  [x, y, w, h] = at(ATLAS.pineTuft);
  pineTuft(g, x + w / 2, y + h / 2, w * 0.45);
  // Bark: a spruce's grey-brown with fine scales, a pine's orange plates with dark furrows between.
  const bark = (box, base, furrow, plates) => {
    [x, y, w, h] = at(box);
    g.fillStyle = base;
    g.fillRect(x, y, w, h);
    for (let n = 0; n < 260; n++) {
      const px = x + random() * w;
      const py = y + random() * h;
      g.fillStyle = n % 3 ? furrow : plates;
      g.fillRect(px, py, (1 + random() * 3) * k, (3 + random() * (plates === furrow ? 4 : 12)) * k);
    }
  };
  bark([0.76, 0.52, 0.84, 0.62], '#4b3a2d', 'rgba(38, 28, 22, 0.8)', 'rgba(112, 96, 82, 0.6)');
  bark([0.86, 0.52, 0.94, 0.62], '#a2603a', 'rgba(70, 38, 24, 0.85)', 'rgba(196, 128, 84, 0.7)');
  // The photographed bark over the painted, where it has come.
  for (const [box, picture] of [[[0.76, 0.52, 0.84, 0.62], photos.barkSpruce], [[0.86, 0.52, 0.94, 0.62], photos.barkPine]]) {
    if (!picture) continue;
    [x, y, w, h] = at(box);
    g.drawImage(picture, x, y, w, h);
  }
  // A whole spruce, side on: the trunk, then branches drooping out each side, tier on tier, smaller upwards.
  const branchPicture = document.createElement('canvas');
  branchPicture.width = 512;
  branchPicture.height = 512;
  branchPicture.getContext('2d').drawImage(canvas, 0, 0, size / 2, size / 2, 0, 0, 512, 512);
  [x, y, w, h] = at(ATLAS.spruceFar);
  const cx = x + w / 2;
  g.fillStyle = '#3d2c20';
  g.fillRect(cx - 5 * k, y + h * 0.1, 10 * k, h * 0.9);
  const tiers = 13;
  for (let k = tiers - 1; k >= 0; k--) {
    const t = k / tiers;
    const ty = y + h * (0.94 - t * 0.9);
    const reach = w * 0.47 * Math.pow(1 - t, 0.95) + 8 * k;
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
  g.fillRect(px - 6 * k, y + h * 0.35, 12 * k, h * 0.65);
  g.fillStyle = '#a2603a';
  g.fillRect(px - 5 * k, y + h * 0.1, 10 * k, h * 0.4);
  for (let n = 0; n < 22; n++) {
    const a = random() * Math.PI * 2;
    const d = Math.sqrt(random());
    pineTuft(g, px + Math.cos(a) * d * w * 0.24, y + h * 0.24 + Math.sin(a) * d * h * 0.17, w * 0.13);
  }
  }
}

/** The twigs in the twigs' photograph: x, y, width, height of each (in its pixels). */
const TWIG_CELLS = [[17, 0, 479, 512], [551, 0, 435, 512], [1060, 0, 440, 512], [1565, 0, 454, 512]];
