// How the 3D world looks, beyond its shapes: the sky (the light scattered in the air, the sun, clouds with depth),
// the haze towards the sun, trees moving in the wind, glints in the snow, snow powder from the skis, and the
// picture's last touch (colour grading, and motion blur at speed). Each is made to cost little: the clouds are a
// few steps through a layer in the sky's own shader, the grading is done as the world is drawn, and the blur is
// one pass over the picture, only while one moves fast or turns.
import * as THREE from '../vendor/three.min.js';

/** Seconds since the world was made: the wind and the clouds move with it. */
export const clock = { value: 0 };

/** The sun's direction (towards it, normalized) for a place's sky. */
export function sunDirection(sky) {
  return new THREE.Vector3(-0.4, sky.sunHeight, -0.8).normalize();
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
export function windInTrees(material) {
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
      #endif`);
  };
  material.customProgramCacheKey = () => 'wind-in-trees';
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
  constructor(count = 260) {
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
          gl_PointSize = 0.05 * 900.0 / -mv.z; }`,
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
  update(seconds, { speedKmh = 0, braking = false, feetY = -1.55, feetZ = -0.75 }) {
    const speed = speedKmh / 3.6;
    this.debt += seconds * (speed > 1 ? speed * 9 + (braking ? 120 : 0) : 0);
    while (this.debt >= 1) {
      this.debt -= 1;
      const i = this.next;
      this.next = (this.next + 1) % this.count;
      const side = Math.random() < 0.5 ? -1 : 1;
      this.positions.set([side * (0.08 + Math.random() * 0.2), feetY + 0.02, feetZ + 0.3 + Math.random() * 0.5], i * 3);
      const kick = braking ? 1.6 : 0.6;
      this.velocity.set([side * Math.random() * kick, 0.4 + Math.random() * kick, speed * (0.25 + Math.random() * 0.25)], i * 3);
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
 * it costs nothing more; the motion blur pass uses it too.
 */
const GRADE = `
  vec3 gradeColor(vec3 c) {
    c = c / (1.0 + max(c - 1.0, 0.0) * 1.2);
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = mix(vec3(l), c, 1.14);
    c *= mix(vec3(0.94, 0.98, 1.07), vec3(1.03, 1.0, 0.96), smoothstep(0.03, 0.5, l));
    c = max(c, 0.0);
    // More contrast round the middle (in linear light: darker darks, whites kept).
    c = mix(c, pow(c, vec3(1.12)), 0.6);
    return c;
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
  renderer.toneMappingExposure = 1.04;
}

/**
 * Motion blur: when the view turns or rushes ahead, the world is drawn into a picture first and blurred on the
 * screen along the way things move (more at the sides, out from the middle, at speed). Standing still and going
 * slowly it costs nothing: the world goes straight to the screen.
 */
export class FinishPass {
  constructor(renderer) {
    this.renderer = renderer;
    this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    this.material = new THREE.ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      uniforms: {
        picture: { value: this.target.texture },
        turn: { value: new THREE.Vector2() },
        rush: { value: 0 },
        exposure: { value: 1 },
      },
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `uniform sampler2D picture; uniform vec2 turn; uniform float rush; uniform float exposure; varying vec2 vUv;
        ${GRADE}
        vec3 toScreen(vec3 c) { return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
        void main() {
          vec2 out_ = vUv - 0.5;
          vec2 step_ = turn + out_ * rush * (0.3 + dot(out_, out_) * 3.0);
          vec3 c = vec3(0.0);
          for (int k = 0; k < 6; k++) c += texture2D(picture, vUv + step_ * (float(k) / 5.0 - 0.5)).rgb;
          gl_FragColor = vec4(toScreen(clamp(gradeColor(c / 6.0 * exposure), 0.0, 1.0)), 1.0);
        }`,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.quad.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
    this.camera = new THREE.Camera();
    this.on = false;
  }

  setSize(width, height) {
    const ratio = this.renderer.getPixelRatio();
    this.target.setSize(Math.round(width * ratio), Math.round(height * ratio));
  }

  /** How much to blur: the view's turn (radians this frame, across and up) and the speed (m/s). */
  blur(turnX, turnY, speed) {
    const t = this.material.uniforms.turn.value;
    t.set(Math.max(-0.03, Math.min(0.03, turnX * 0.35)), Math.max(-0.02, Math.min(0.02, turnY * 0.35)));
    const rush = Math.min(0.05, Math.max(0, speed - 4) * 0.003);
    this.material.uniforms.rush.value = rush;
    // Blurred only when one would see it (a few pixels of blur or more).
    this.on = Math.abs(t.x) + Math.abs(t.y) > 0.002 || rush > 0.004;
  }

  /** Draws the scene: blurred through the pass's picture, or straight to the screen. */
  render(scene, camera) {
    const r = this.renderer;
    if (!this.on) {
      r.clear();
      r.render(scene, camera);
      return;
    }
    this.material.uniforms.exposure.value = r.toneMappingExposure;
    r.setRenderTarget(this.target);
    r.clear();
    r.render(scene, camera);
    r.setRenderTarget(null);
    r.clear();
    r.render(this.scene, this.camera);
  }

  dispose() {
    this.target.dispose();
    this.material.dispose();
    this.quad.geometry.dispose();
  }
}
