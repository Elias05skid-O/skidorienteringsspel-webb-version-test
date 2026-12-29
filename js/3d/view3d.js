// The race seen with the skier's own eyes, in 3D: the world of the course (world.js) round the skier, and the
// map in the map holder on the chest, as in a real ski-O race. The race itself (speed, trails, controls, time) is
// the same as on the 2D map: this only shows it. The map in the holder is the race's own map drawing, turned so
// the way the skier looks is up, as a skier turns the holder.
import * as THREE from '../vendor/three.min.js';
import { buildWorld } from './world.js';
import { IS_TEST } from '../site.js';
import { placeOf } from './places.js';
import { SkierRig } from './skier3d.js';
import { OtherSkiers } from './others3d.js';
import { Snowfall, thumbCompass, RaceSounds, startPlace, finishCrowd, SkiTracks } from './extras.js';
import { loadPhotos, skyLight, clock, skyDome, sunDirection, hazeTowardsSun, gradeColours, SnowPowder, TreeSnow, treeShadowMaterial, shadowStrip } from './look.js';

/** The eyes are this high (m) above the snow. */
const EYE_HEIGHT = 1.7;
/** How the eyes go up and down with each push, in meters, at full speed. */
const BOB_METERS = 0.035;
/** Pushes per second, at full speed. */
const BOB_RATE = 1.1;
/** The legs as springs (per second², per second): a bump is taken in the knees, and the body settles again. */
const KNEE_SPRING = 90;
const KNEE_DAMPING = 13;
/** The knees bend at most this much (m) on a bump. */
const KNEE_BEND_MOST = 0.35;
/** The map holder's picture has this many pixels each way. */
const HOLDER_PIXELS = 1024;
/** The map holder, as seen: low on the chest, or lifted up to read. */
const HOLDER_DOWN = { y: -0.37, z: -0.5, tilt: -0.6, size: 0.3 };
const HOLDER_UP = { y: -0.1, z: -0.5, tilt: -0.08, size: 0.5 };
/** The eyes turn after the way skied this smoothly (seconds), so they look straight along the trail. */
const TURN_SECONDS = 0.12;
/** The holder goes up or down in about this many seconds. */
const HOLDER_SECONDS = 0.07;

export class FirstPersonView {
  constructor(race) {
    this.race = race;
    this.course = race.course;
    this.place = placeOf(this.course.id);
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'view3d';
    race.canvas.after(this.canvas);
    this.hint = document.createElement('div');
    this.hint.className = 'view3d-hint';
    // The corners of the view a little darker, as through a camera (drawn by the page, not the 3D).
    this.vignette = document.createElement('div');
    this.vignette.className = 'view3d-vignette';
    this.canvas.after(this.vignette);
    // A film's grain over the picture (drawn by the page: costs the 3D nothing).
    this.grain = grainPicture();
    this.grain.className = 'view3d-grain';
    this.vignette.after(this.grain);
    this.hint.textContent = 'Bygger 3D-världen …';
    this.canvas.after(this.hint);
    // The test site: how much of the trees' budget is drawn (world.js, TREE_TRIANGLE_BUDGET).
    if (IS_TEST) {
      this.meter = document.createElement('div');
      this.meter.className = 'view3d-meter';
      this.hint.after(this.meter);
    }
    this.lifted = false;
    this.holderShare = 0;
    this.bob = 0;
    this.eyeY = null;
    this.ready = false;
    this.sounds = new RaceSounds();
    this.punches = 0;
    this.onKey = (e) => {
      this.sounds.wake();
      if (e.code === 'KeyK' && !e.repeat) this.lifted = !this.lifted;
      // G: the world as a wireframe (its triangles), and back.
      // (Not against others: there G uses a gadget.)
      if (e.code === 'KeyG' && !e.repeat && this.scene && !this.race.options.managed) this.wireframe(!this.scene.overrideMaterial);
    };
    // On a touch screen a tap on the map in its holder (at the bottom, in the middle) lifts it up to read, as K;
    // lifted, a tap anywhere (not on a button) puts it down.
    this.onTouch = (e) => {
      this.sounds.wake();
      if (e.pointerType === 'mouse' || e.target?.closest?.('button, .stick, .touch-controls, .corner-menu, .gadget-bar, .watch-bar, .splits, .info')) return;
      const box = this.canvas.getBoundingClientRect();
      const x = (e.clientX - box.left) / box.width;
      const y = (e.clientY - box.top) / box.height;
      if (this.lifted || (y > 0.62 && Math.abs(x - 0.5) < 0.2)) this.lifted = !this.lifted;
    };
    window.addEventListener('keydown', this.onKey);
    window.addEventListener('pointerdown', this.onTouch);
    // Built a moment later, so the note is on the screen while the world is made.
    // The photographs (sky, twigs, bark, snow) come while the world is made; until then the painted ones stand.
    loadPhotos();
    this.timer = setTimeout(() => this.build(), 30);
  }

  build() {
    const sky = this.place.sky;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    // The haze is lighter towards the sun (look.js); set before anything is drawn.
    hazeTowardsSun(sky);
    gradeColours(this.renderer);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(sky.horizon);
    this.scene.fog = new THREE.Fog(sky.fog, sky.fogNear, sky.fogFar);
    this.scene.add(new THREE.HemisphereLight(sky.skyLight ?? 0xeaf2ff, sky.groundLight ?? 0xc4ccd6, sky.skyLightStrength ?? 2.0));
    const sun = new THREE.DirectionalLight(sky.sun, sky.light ?? 1.9);
    sun.position.copy(sunDirection(sky));
    this.scene.add(sun);
    this.dome = skyDome(sky, sky.fogFar + 40);
    this.scene.add(this.dome);

    this.world = buildWorld(this.course, this.place);
    this.scene.add(this.world.group);
    // The start (its clock, gate and flags), the people at the finish, and one's own tracks off the trails.
    const m = this.course.metersPerPixel;
    const meters = (x, z) => this.world.heightAt(x / m, z / m);
    const layout = this.race.layout;
    this.start = startPlace(layout.start, layout.startHeading ?? 0, this.world.heightAt, m);
    this.scene.add(this.start.group);
    const last = layout.controls[layout.controls.length - 1] ?? layout.start;
    // People and posts stand a few meters from the trails' lines (the finish area may be all trail on the map).
    const free = (x, y) => {
      const ix = Math.round(x);
      const iy = Math.round(y);
      if (ix < 0 || iy < 0 || ix >= this.course.width || iy >= this.course.height) return false;
      const near = this.course.graph.nearest({ x, y });
      return (!near || near.gap * m > 3.6) && !this.course.isBlocked(ix, iy);
    };
    this.crowd = finishCrowd(layout.finish, Math.atan2(layout.finish.x - last.x, last.y - layout.finish.y),
      this.world.heightAt, m, free);
    this.scene.add(this.crowd.group);
    this.tracks = new SkiTracks(2400, sunDirection(sky));
    this.tracks.heightAt = meters;
    this.scene.add(this.tracks.mesh);
    // The skier's own shadow on the snow, long in the low sun.
    this.shadow = new THREE.InstancedMesh(shadowStrip(), treeShadowMaterial('person', this.world.ground3d, sky), 1);
    this.shadow.frustumCulled = false;
    this.shadow.renderOrder = 1;
    this.scene.add(this.shadow);
    this.treeSnow = new TreeSnow();
    this.scene.add(this.treeSnow.points);
    if (this.place.snowfall !== 0) {
      this.snow = new Snowfall();
      this.scene.add(this.snow.points);
    }

    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, sky.fogFar + 60);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    // The skier's own skis, poles and arms, and the map holder: drawn after the world, in the eyes' space, so the
    // snow or a tree never cuts them.
    this.rigScene = new THREE.Scene();
    this.rigScene.add(new THREE.HemisphereLight(sky.skyLight ?? 0xf2f7ff, 0x9aa4ae, (sky.skyLightStrength ?? 2.0) * 1.05));
    const rigSun = new THREE.DirectionalLight(sky.sun, (sky.light ?? 1.9) * 0.6);
    rigSun.position.set(-0.5, 1, 0.4);
    this.rigScene.add(rigSun);
    this.rigCamera = new THREE.PerspectiveCamera(70, 1, 0.02, 20);
    this.rig = new SkierRig();
    this.rigScene.add(this.rig.group);
    this.powder = new SnowPowder();
    this.rigScene.add(this.powder.points);
    this.renderer.autoClear = false;
    this.buildHolder();
    this.resize();
    this.onResize = () => this.resize();
    window.addEventListener('resize', this.onResize);
    this.hint.textContent = this.race.touch
      ? 'Spaken: åk och sväng  ·  Broms (+ spaken åt sidan: sladd)  ·  tryck på kartan: läs den  ·  Vänd · Spår · Göm'
      : this.race.followTrails
      ? '↑ åk  ·  mellanslag bromsa  ·  tryck ← → välj väg  ·  håll ← → gena  ·  ↓ vänd  ·  K läs kartan  ·  P dölj dig'
      : '↑ åk  ·  ← → styr  ·  mellanslag + ← → sladd  ·  ↓ vänd  ·  K läs kartan  ·  P dölj dig  ·  T följ spåren';
    this.hintUntil = performance.now() + 8000;
    this.world.bakeFarTrees?.(this.renderer);
    this.warmUp();
    this.ready = true;
    loadPhotos().then((all) => this.usePhotos(all));
  }

  /** The photographs in: the sky's, the light from the sky on made things, and in the trees and the snow. */
  usePhotos(all) {
    if (this.gone || !this.renderer) return;
    this.dome.usePhotos(all);
    this.world.usePhotos?.(all);
    // (The trees' picture was painted anew with the photographs: the far trees' pictures drawn again in it.)
    this.world.bakeFarTrees?.(this.renderer);
    const light = skyLight(this.renderer, all, this.place.sky);
    if (!light) return;
    this.skyLight = light;
    // (Only for the skier's own skis, poles and gloves, near: on the world's large surfaces, the trails, it costs
    // more than it shows.)
    for (const scene of [this.rigScene]) {
      scene.environment = light.texture;
      scene.environmentIntensity = 0.6;
      scene.environmentRotation.y = light.turn;
    }
  }

  /** The map holder: a dark board with the map on it, held in front of the chest. */
  buildHolder() {
    this.holderCanvas = document.createElement('canvas');
    this.holderCanvas.width = HOLDER_PIXELS;
    this.holderCanvas.height = HOLDER_PIXELS;
    this.holderG = this.holderCanvas.getContext('2d');
    this.holderTexture = new THREE.CanvasTexture(this.holderCanvas);
    this.holderTexture.colorSpace = THREE.SRGBColorSpace;
    this.holderTexture.anisotropy = 16;
    this.holder = new THREE.Group();
    const board = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.1, 0.04),
      new THREE.MeshBasicMaterial({ color: 0x1d2228, fog: false }));
    board.position.z = -0.025;
    const map = new THREE.Mesh(new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: this.holderTexture, fog: false, toneMapped: false }));
    this.holder.add(board, map);
    map.position.z = 0.002;
    // The thumb compass, at the lower right corner of the map.
    this.compass = thumbCompass();
    this.compass.position.set(0.38, 0.38, 0.006);
    this.holder.add(this.compass);
    this.rigScene.add(this.holder);
  }

  resize() {
    if (!this.renderer) return;
    const w = this.race.mapBox.clientWidth;
    const h = this.race.mapBox.clientHeight;
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = w + 'px';
    this.canvas.style.height = h + 'px';
    this.camera.aspect = w / Math.max(1, h);
    // A narrow screen (a phone held upright) sees more to the sides.
    this.camera.fov = this.camera.aspect < 1 ? 85 : 70;
    this.camera.updateProjectionMatrix();
    this.rigCamera.aspect = this.camera.aspect;
    this.rigCamera.fov = this.camera.fov;
    this.rigCamera.updateProjectionMatrix();
  }

  /**
   * The ground, trails and houses all round the start sent to the graphics card now (drawn once each way into a
   * tiny picture), not the first time one looks that way, which would stop the picture for a moment.
   */
  warmUp() {
    const p = this.race.skier.position;
    const m = this.course.metersPerPixel;
    const camera = this.camera.clone();
    camera.position.set(p.x * m, this.world.heightAt(p.x, p.y) + 1.7, p.y * m);
    camera.fov = 100;
    camera.aspect = 1.6;
    camera.updateProjectionMatrix();
    const target = new THREE.WebGLRenderTarget(8, 8);
    const trees = this.world.group.children.filter((c) => c.userData.updateDetail);
    trees.forEach((t) => { t.visible = false; });
    this.renderer.setRenderTarget(target);
    // Every material's program made now too, also of things not seen from the start (a bridge, a fence, a power
    // line further on), so that none is made the first time one comes in sight, which would stop the picture.
    this.renderer.compile(this.scene, camera);
    for (let k = 0; k < 4; k++) {
      camera.rotation.set(-0.1, (k * Math.PI) / 2, 0);
      camera.updateMatrixWorld();
      this.renderer.render(this.scene, camera);
    }
    this.renderer.setRenderTarget(null);
    trees.forEach((t) => { t.visible = true; });
    target.dispose();
  }

  /** The world as a wireframe: each object's triangles as lines, or back to the world as it looks. */
  wireframe(on) {
    if (on) {
      this.wire ??= new THREE.MeshBasicMaterial({ color: 0x1f3550, wireframe: true });
      this.scene.overrideMaterial = this.wire;
      this.scene.background = new THREE.Color(0xf4f6f9);
    } else {
      this.scene.overrideMaterial = null;
      this.scene.background = new THREE.Color(this.place.sky.horizon);
    }
    this.dome.visible = !on;
    if (this.snow) this.snow.points.visible = !on;
  }

  /** Called after each frame of the race. */
  render(realSeconds) {
    if (!this.ready) return;
    const race = this.race;
    const m = this.course.metersPerPixel;
    const p = race.skier.position;
    // (In a skid, the way one goes, the skis turned across it.)
    const look = (race.lookHeading ?? race.skier.heading) - (race.skidYaw ?? 0) * 0.8;
    if (this.heading == null) this.heading = look;
    const turn = Math.atan2(Math.sin(look - this.heading), Math.cos(look - this.heading));
    this.heading += Math.abs(turn) > 1.2 ? turn : turn * (1 - Math.exp(-realSeconds / TURN_SECONDS));
    const heading = this.heading;
    // (On a bridge or under it, as the skier came to it.)
    const ground = this.world.skierGround(p.x, p.y, heading);
    const speedShare = Math.min(1, (race.skier.speedKmh || 0) / 25);
    this.bob += realSeconds * BOB_RATE * Math.PI * 2 * (speedShare > 0.05 ? 1 : 0);
    // The legs as springs: the feet follow the snow, the body (the eyes) comes after on bent knees, so a bump is
    // taken in the legs, not as stiff legs (a spring and damper between the feet and the body).
    // (In a skid one sinks low on bent knees, as a slalom skier.)
    const stand = ground + EYE_HEIGHT + Math.sin(this.bob) * BOB_METERS * speedShare
      - (race.skidding ? 0.22 * Math.min(1, Math.abs(race.lean ?? 0)) : 0);
    if (this.eyeY == null) { this.eyeY = stand; this.eyeSpeed = 0; }
    const dt = Math.min(0.05, realSeconds);
    for (let k = 0; k < 4; k++) {
      const pull = KNEE_SPRING * (stand - this.eyeY) - KNEE_DAMPING * this.eyeSpeed;
      this.eyeSpeed += pull * (dt / 4);
      this.eyeY += this.eyeSpeed * (dt / 4);
    }
    // The knees bend at most so far, and the body never goes below them.
    this.eyeY = Math.min(stand + 0.12, Math.max(stand - KNEE_BEND_MOST, this.eyeY));
    // How much the knees are bent now (m): the skis come up towards the eyes.
    this.knees = stand - this.eyeY;
    clock.value += realSeconds;
    const sway = this.rig.update(realSeconds, { speedKmh: race.skier.speedKmh, trail: race.trail?.key ?? 'none',
      braking: !!race.braking,
      skid: race.skidding ? { yaw: race.skidYaw ?? 0, lean: race.lean ?? 0 } : null,
      knees: this.knees ?? 0,
      grade: Number.isFinite(race.grade) ? race.grade : 0 });
    // Skating, the eyes go over to each side in turn.
    this.camera.position.set(p.x * m + Math.cos(heading) * sway, this.eyeY, p.y * m + Math.sin(heading) * sway);
    // Looking a little down, more so downhill, as a skier looks at the way ahead.
    const ahead = this.world.skierGround(p.x + Math.sin(heading) * 8 / m, p.y - Math.cos(heading) * 8 / m);
    const slope = Math.atan2(ahead - ground, 8);
    // (Leaning into a turn, more in a skid.)
    this.camera.rotation.set(-0.08 + slope * 0.6, -heading, -sway * 0.25 - (race.lean ?? 0) * (race.skidding ? 0.24 : 0.12));
    this.camera.updateMatrixWorld();
    const drawn = this.world.updateDetail?.(this.camera.position, this.place.sky.fogFar, this.camera);
    if (drawn && this.meter) {
      this.meter.textContent = `Skogsbitar byggda ${drawn.made} · träd ${Math.round(drawn.triangles / 1000)}k / ${Math.round(drawn.budget / 1000)}k trianglar`
        + (drawn.behind ? ` · ${drawn.behind} skogsbitar skymda` : '')
        + (drawn.full ? ` · taket nått, ${drawn.hidden} skogsbitar längst bort dolda` : '');
      this.meter.classList.toggle('full', drawn.full);
    }
    // The skier's shadow, from the feet along the ground away from the sun.
    this.shadowMatrix ??= new THREE.Matrix4();
    this.shadowMatrix.makeScale(1.8, 1.8, 1.8).setPosition(p.x * m, ground, p.y * m);
    this.shadow.setMatrixAt(0, this.shadowMatrix);
    this.shadow.instanceMatrix.needsUpdate = true;
    this.treeSnow.update(realSeconds, () => this.world.treeNear?.(this.camera.position));
    this.powder.update(realSeconds, { speedKmh: race.skier.speedKmh || 0, braking: !!race.braking || !!race.skidding });

    this.dome.position.copy(this.camera.position);
    this.snow?.update(realSeconds, this.camera.position);
    this.start.update();
    this.crowd.update(realSeconds, this.camera.position);
    // The other players, as whole skiers: made only when there are any.
    if (race.others?.length || this.otherSkiers) {
      this.otherSkiers ??= new OtherSkiers(this.scene, this.world.heightAt, m, this.world.trailUnder);
      this.otherSkiers.update(realSeconds, race.others, this.camera.position);
    }
    if (!race.fp && this.tracks.count) this.tracks.clear();
    this.tracks.update(p.x * m, p.y * m, this.tracks.heightAt,
      !!race.fp && !race.fp.onTrail && (race.skier.speedKmh || 0) > 1.5);
    this.updateHolder(realSeconds);
    // The compass's needle points north on the map as it is turned in the holder.
    this.compass.userData.needle.rotation.z = race.cameraTurn ?? look;
    this.sounds.skiing(speedShare, (this.rig.phase ?? 0) % 1);
    // A control punched: the unit beeps, and the time shows for a moment.
    const punched = race.progress.punchTimes.length;
    if (punched > this.punches) this.sounds.beep();
    this.punches = punched;
    // The race's messages (a control taken, the way at the next junction) show in the middle of the view: on the
    // map in the holder they would be too small to read.
    const toastLeft = (race.toastUntil ?? 0) * 1000 - performance.now();
    if (race.toast && race.toast !== this.toastShown && toastLeft > 0) {
      this.hint.textContent = race.toast;
      this.hint.classList.remove('faded');
      this.hintUntil = performance.now() + Math.max(1500, toastLeft);
    }
    this.toastShown = race.toast;
    // A little wider at speed, so the speed is felt.
    const fov = 70 + 8 * speedShare;
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov += (fov - this.camera.fov) * (1 - Math.exp(-realSeconds / 0.6));
      this.camera.updateProjectionMatrix();
    }
    if (this.hintUntil && performance.now() > this.hintUntil) {
      this.hint.classList.add('faded');
      this.hintUntil = 0;
    }
    this.renderer.clear();
    this.renderer.render(this.scene, this.camera);
    this.renderer.clearDepth();
    this.renderer.render(this.rigScene, this.rigCamera);
  }

  /** Copies the middle of the race's map drawing into the holder, and moves the holder up or down. */
  updateHolder(realSeconds) {
    const source = this.race.canvas;
    const side = Math.min(source.width, source.height);
    this.holderG.drawImage(source, (source.width - side) / 2, (source.height - side) / 2, side, side,
      0, 0, HOLDER_PIXELS, HOLDER_PIXELS);
    this.holderTexture.needsUpdate = true;
    const goal = this.lifted ? 1 : 0;
    this.holderShare += (goal - this.holderShare) * (1 - Math.exp(-realSeconds / HOLDER_SECONDS));
    const t = this.holderShare;
    const mix = (a, b) => a + (b - a) * t;
    this.holder.position.set(0, mix(HOLDER_DOWN.y, HOLDER_UP.y), mix(HOLDER_DOWN.z, HOLDER_UP.z));
    this.holder.rotation.set(mix(HOLDER_DOWN.tilt, HOLDER_UP.tilt), 0, 0);
    const size = mix(HOLDER_DOWN.size, HOLDER_UP.size);
    this.holder.scale.set(size, size, size);
  }

  dispose() {
    this.gone = true;
    this.skyLight?.dispose();
    this.dome?.disposePhoto?.();
    clearTimeout(this.timer);
    window.removeEventListener('keydown', this.onKey);
    window.removeEventListener('pointerdown', this.onTouch);
    this.sounds.dispose();
    this.snow?.dispose();
    this.start?.dispose();
    this.crowd?.dispose();
    this.otherSkiers?.dispose();
    this.tracks?.dispose();
    if (this.onResize) window.removeEventListener('resize', this.onResize);
    this.world?.dispose();
    this.rig?.dispose();
    this.powder?.dispose();
    this.treeSnow?.dispose();
    if (this.shadow) { this.shadow.geometry.dispose(); this.shadow.material.dispose(); }
    this.wire?.dispose();
    if (this.dome) { this.dome.material.uniforms.clouds.value.dispose(); this.dome.material.dispose(); this.dome.geometry.dispose(); }
    this.holderTexture?.dispose();
    this.renderer?.dispose();
    this.canvas.remove();
    this.hint.remove();
    this.vignette.remove();
    this.grain.remove();
  }
}

/** A picture of film grain (noise round mid grey), laid over the view (and moved a little, see the page's style). */
function grainPicture() {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 600;
  const g = canvas.getContext('2d');
  const image = g.createImageData(900, 600);
  for (let i = 0; i < image.data.length; i += 4) {
    const v = 128 + (Math.random() + Math.random() + Math.random() - 1.5) * 70;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = v;
    image.data[i + 3] = 255;
  }
  g.putImageData(image, 0, 0);
  return canvas;
}
