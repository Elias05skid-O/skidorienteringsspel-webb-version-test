// The other players in 3D: each a whole skier (skis, boots, legs, a race suit in the player's colour with the
// number on the bib, arms with poles, a cap, and the map holder on the chest), skiing as fast as they go. Made
// only when there are other players, and only those near enough are drawn; nothing at all when skiing alone.
import * as THREE from '../vendor/three.min.js';

/** Players further off than this (m) are not drawn (the haze hides them by then). */
const SHOWN_METERS = 160;
/** How quickly a figure catches up with where its player was last heard of (s). */
const FOLLOW_SECONDS = 0.18;

export class OtherSkiers {
  /**
   * heightAt(x, y): the ground's height at a point on the map (pixels); m: meters per pixel; trailUnder(x, y):
   * the trail there (its key: wide, narrow, ...), for how they ski.
   */
  constructor(scene, heightAt, m, trailUnder = null) {
    this.scene = scene;
    this.heightAt = heightAt;
    this.trailUnder = trailUnder;
    this.m = m;
    this.figures = new Map();
    this.shared = null;
  }

  /**
   * Each frame: others is the race's list of other players ({ position, heading, color, label }); eye, the
   * camera's place (only those near it are drawn).
   */
  update(seconds, others, eye) {
    const seen = new Set();
    for (const other of others ?? []) {
      const key = other.label;
      seen.add(key);
      let figure = this.figures.get(key);
      if (!figure) {
        this.shared ??= sharedParts();
        figure = makeFigure(this.shared, other.color, other.label);
        figure.at = { x: other.position.x, y: other.position.y };
        figure.heading = other.heading;
        this.figures.set(key, figure);
        this.scene.add(figure.root);
      }
      // Where the player is now, followed smoothly (the news of it comes a few times a second); how fast they go
      // from how far the news moves.
      const step = 1 - Math.exp(-seconds / FOLLOW_SECONDS);
      const before = { x: figure.at.x, y: figure.at.y };
      figure.at.x += (other.position.x - figure.at.x) * step;
      figure.at.y += (other.position.y - figure.at.y) * step;
      const turn = Math.atan2(Math.sin(other.heading - figure.heading), Math.cos(other.heading - figure.heading));
      figure.heading += turn * step;
      const moved = Math.hypot(figure.at.x - before.x, figure.at.y - before.y) * this.m;
      const kmh = seconds > 0 ? moved / seconds * 3.6 : 0;
      figure.kmh += (kmh - figure.kmh) * (1 - Math.exp(-seconds / 0.5));
      const x = figure.at.x * this.m;
      const z = figure.at.y * this.m;
      const far = Math.hypot(x - eye.x, z - eye.z);
      figure.root.visible = far < SHOWN_METERS;
      if (!figure.root.visible) continue;
      const ground = this.heightAt(figure.at.x, figure.at.y);
      // The slope under the skis, along the way the player goes (for the pose: herringbone up, tuck down).
      const ahead = this.heightAt(figure.at.x + Math.sin(figure.heading) * 3 / this.m,
        figure.at.y - Math.cos(figure.heading) * 3 / this.m);
      const grade = (ahead - ground) / 3;
      figure.root.position.set(x, ground, z);
      figure.root.rotation.y = -figure.heading;
      pose(figure, seconds, figure.kmh, grade, this.trailUnder?.(figure.at.x, figure.at.y)?.key ?? 'none');
    }
    for (const [key, figure] of this.figures) {
      if (seen.has(key)) continue;
      this.scene.remove(figure.root);
      figure.dispose();
      this.figures.delete(key);
    }
  }

  dispose() {
    for (const figure of this.figures.values()) {
      this.scene.remove(figure.root);
      figure.dispose();
    }
    this.figures.clear();
    if (this.shared) for (const thing of Object.values(this.shared)) thing.dispose();
    this.shared = null;
  }
}

/** The shapes and materials all figures share (only the suit and the bib are each player's own). */
function sharedParts() {
  const capsule = (r, length) => {
    const g = new THREE.CapsuleGeometry(r, length, 4, 10);
    g.translate(0, -length / 2, 0);
    return g;
  };
  const ski = new THREE.BoxGeometry(0.05, 0.02, 1.95);
  // The tip bent up a little.
  const p = ski.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getZ(i) < -0.9) p.setY(i, p.getY(i) + 0.05);
  ski.computeVertexNormals();
  const pole = new THREE.CylinderGeometry(0.008, 0.006, 1.5, 6);
  pole.translate(0, -0.75, 0);
  const basket = new THREE.TorusGeometry(0.035, 0.006, 4, 10);
  basket.rotateX(Math.PI / 2);
  basket.translate(0, -1.4, 0);
  const holder = new THREE.BoxGeometry(0.32, 0.22, 0.012);
  return {
    thigh: capsule(0.075, 0.36),
    shin: capsule(0.06, 0.38),
    upperArm: capsule(0.05, 0.25),
    forearm: capsule(0.042, 0.24),
    torso: new THREE.CapsuleGeometry(0.15, 0.36, 4, 12),
    head: new THREE.SphereGeometry(0.11, 14, 10),
    cap: new THREE.SphereGeometry(0.118, 14, 8, 0, Math.PI * 2, 0, Math.PI * 0.55),
    glove: new THREE.SphereGeometry(0.045, 8, 6),
    boot: new THREE.BoxGeometry(0.1, 0.1, 0.28),
    ski,
    pole,
    basket,
    holder,
    holderBar: new THREE.CylinderGeometry(0.01, 0.01, 0.34, 6),
    black: new THREE.MeshStandardMaterial({ color: 0x18191c, roughness: 0.55 }),
    skin: new THREE.MeshStandardMaterial({ color: 0xe0b394, roughness: 0.7 }),
    skiMaterial: new THREE.MeshStandardMaterial({ color: 0x14161a, roughness: 0.35, metalness: 0.1 }),
    poleMaterial: new THREE.MeshStandardMaterial({ color: 0x2a2c31, roughness: 0.3, metalness: 0.6 }),
    map: new THREE.MeshLambertMaterial({ map: mapPicture() }),
  };
}

/** A little map for the holder: seen from a few meters off, the colours of an orienteering map. */
function mapPicture() {
  const canvas = document.createElement('canvas');
  canvas.width = 64;
  canvas.height = 48;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fbfaf3';
  g.fillRect(0, 0, 64, 48);
  g.fillStyle = '#c6e6b6';
  g.fillRect(6, 4, 30, 22);
  g.fillStyle = '#f6d58f';
  g.fillRect(36, 26, 22, 16);
  g.strokeStyle = '#1f9a4a';
  g.lineWidth = 2;
  g.beginPath();
  g.moveTo(0, 30);
  g.bezierCurveTo(20, 20, 40, 40, 64, 12);
  g.moveTo(24, 0);
  g.lineTo(30, 48);
  g.stroke();
  g.strokeStyle = '#b0369c';
  g.beginPath();
  g.arc(44, 18, 5, 0, Math.PI * 2);
  g.stroke();
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** The bib: white, with the player's number, on the suit's colour round it. */
function bibPicture(color, label) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const g = canvas.getContext('2d');
  g.fillStyle = `rgb(${color.join(',')})`;
  g.fillRect(0, 0, 128, 128);
  g.fillStyle = '#f4f4f2';
  g.fillRect(24, 30, 80, 70);
  g.fillStyle = '#111';
  // The number or the name, as large as fits on the bib.
  const text = String(label).slice(0, 12);
  let size = 56;
  g.font = `bold ${size}px sans-serif`;
  while (size > 14 && g.measureText(text).width > 74) {
    size -= 2;
    g.font = `bold ${size}px sans-serif`;
  }
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 64, 67);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * One skier, facing -z (as the camera does), its feet at 0: joints as groups, so that a pose is a few turns
 * (pose()). The skis hang from the feet and are kept level.
 */
function makeFigure(parts, color, label) {
  const suitColor = new THREE.Color(`rgb(${color.join(',')})`);
  const suit = new THREE.MeshStandardMaterial({ color: suitColor, roughness: 0.45 });
  const dark = new THREE.MeshStandardMaterial({ color: suitColor.clone().multiplyScalar(0.35), roughness: 0.5 });
  const bibTexture = bibPicture(color, label);
  const bib = new THREE.MeshStandardMaterial({ map: bibTexture, roughness: 0.6 });
  const mesh = (geometry, material) => new THREE.Mesh(geometry, material);
  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.position.y = 0.92;
  root.add(hips);
  const legs = [-1, 1].map((side) => {
    const hip = new THREE.Group();
    hip.position.x = side * 0.1;
    hip.add(mesh(parts.thigh, dark));
    const knee = new THREE.Group();
    knee.position.y = -0.43;
    knee.add(mesh(parts.shin, dark));
    hip.add(knee);
    const ankle = new THREE.Group();
    ankle.position.y = -0.45;
    knee.add(ankle);
    const boot = mesh(parts.boot, parts.black);
    boot.position.set(0, -0.02, -0.04);
    const ski = mesh(parts.ski, parts.skiMaterial);
    ski.position.set(0, -0.07, -0.08);
    ankle.add(boot, ski);
    hips.add(hip);
    return { hip, knee, ankle };
  });
  const body = new THREE.Group();
  hips.add(body);
  const torso = mesh(parts.torso, suit);
  torso.position.y = 0.3;
  torso.scale.set(1.05, 1, 0.75);
  // The bib, front and back.
  for (const side of [-1, 1]) {
    const plate = mesh(new THREE.PlaneGeometry(0.22, 0.22), bib);
    plate.position.set(0, 0.32, side * 0.118);
    if (side > 0) plate.rotation.y = Math.PI;
    body.add(plate);
  }
  body.add(torso);
  const head = mesh(parts.head, parts.skin);
  head.position.y = 0.74;
  const cap = mesh(parts.cap, suit);
  cap.position.y = 0.755;
  body.add(head, cap);
  // The map holder on the chest, tilted up to be read, on its bar.
  const holder = new THREE.Group();
  holder.position.set(0, 0.36, -0.2);
  holder.rotation.x = -1.0;
  const board = mesh(parts.holder, parts.map);
  const bar = mesh(parts.holderBar, parts.black);
  bar.rotation.z = Math.PI / 2;
  bar.position.y = -0.11;
  holder.add(board, bar);
  body.add(holder);
  const arms = [-1, 1].map((side) => {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.2, 0.52, 0);
    shoulder.add(mesh(parts.upperArm, suit));
    const elbow = new THREE.Group();
    elbow.position.y = -0.3;
    elbow.add(mesh(parts.forearm, suit));
    shoulder.add(elbow);
    const hand = new THREE.Group();
    hand.position.y = -0.29;
    hand.add(mesh(parts.glove, parts.black));
    elbow.add(hand);
    const pole = new THREE.Group();
    pole.add(mesh(parts.pole, parts.poleMaterial), mesh(parts.basket, parts.black));
    hand.add(pole);
    body.add(shoulder);
    return { shoulder, elbow, hand, pole };
  });
  return {
    root, hips, body, legs, arms, kmh: 0, phase: Math.random(),
    dispose() {
      suit.dispose();
      dark.dispose();
      bib.dispose();
      bibTexture.dispose();
      root.traverse((o) => { if (o.isMesh && o.geometry.type === 'PlaneGeometry') o.geometry.dispose(); });
    },
  };
}

/**
 * The pose for the speed, the slope and the trail: standing; skating (V2: a push with both poles on each skate)
 * on the wide trails and up hills; double poling elsewhere; the tuck down steep hills. (No diagonal stride.)
 */
function pose(figure, seconds, kmh, grade, trail) {
  const speed = kmh / 3.6;
  const moving = Math.min(1, speed / 2);
  const tuck = kmh > 18 && grade < -0.06;
  const skate = !tuck && moving > 0.2 && (trail === 'wide' || grade > 0.03);
  // A skating cycle (two skates) is some 8 m; a double pole some 3.2 m.
  figure.phase = (figure.phase + seconds * speed / (skate ? 8 : 3.2)) % 1;
  const a = figure.phase * Math.PI * 2;
  const [left, right] = figure.legs;
  for (const leg of figure.legs) { leg.hip.rotation.z = 0; leg.ankle.rotation.y = 0; leg.ankle.rotation.z = 0; }
  figure.hips.position.x = 0;
  figure.body.rotation.z = 0;
  // Both poles together: up in front, then a push down and back (push: 0 to 1), the body folding over them.
  const poles = (push, lean) => {
    figure.body.rotation.x = -(lean + push * 0.5 * moving);
    for (const arm of figure.arms) {
      arm.shoulder.rotation.set(0.9 + 0.5 * moving - push * 1.4 * moving, 0, 0);
      arm.elbow.rotation.x = 0.45 - push * 0.3;
      // Planted near upright, pushed back.
      arm.poleAim = -0.15 - push * 0.85 * moving;
    }
  };
  if (tuck) {
    figure.body.rotation.x = -1.1;
    figure.hips.position.y = 0.66;
    for (const leg of figure.legs) { leg.hip.rotation.x = 1.0; leg.knee.rotation.x = -1.5; }
    for (const arm of figure.arms) {
      arm.shoulder.rotation.set(1.3, 0, 0);
      arm.elbow.rotation.x = 1.2;
      // The poles under the arms, back along the body.
      arm.poleAim = -1.75;
    }
  } else if (skate) {
    // The weight from ski to ski: the free leg pushes out to its side, its ski's tip turned out (the V); a pole
    // push with each skate.
    const s = Math.sin(a);
    figure.hips.position.x = s * 0.12 * moving;
    figure.hips.position.y = 0.86;
    figure.body.rotation.z = -s * 0.1 * moving;
    left.hip.rotation.z = -(0.08 + 0.32 * Math.max(0, s)) * moving;
    right.hip.rotation.z = (0.08 + 0.32 * Math.max(0, -s)) * moving;
    for (const [leg, side, load] of [[left, -1, Math.max(0, -s)], [right, 1, Math.max(0, s)]]) {
      leg.hip.rotation.x = 0.3 + load * 0.15;
      leg.knee.rotation.x = -0.45 - load * 0.25;
      leg.ankle.rotation.y = -side * 0.2 * moving;
      leg.ankle.rotation.z = -leg.hip.rotation.z;
    }
    poles(Math.max(0, Math.sin(a * 2)), 0.3 + Math.max(0, grade) * 1.2);
  } else {
    const push = moving > 0.2 ? Math.max(0, Math.sin(a)) : 0;
    figure.hips.position.y = 0.92 - push * 0.08;
    for (const leg of figure.legs) { leg.hip.rotation.x = 0.15 + push * 0.2; leg.knee.rotation.x = -0.3 - push * 0.3; }
    poles(push, 0.12 + 0.13 * moving);
  }
  // The arms a little out from the body.
  figure.arms[0].shoulder.rotation.z = -0.12;
  figure.arms[1].shoulder.rotation.z = 0.12;
  // The skis level (the turns of the joints above them undone at the ankle), each pole at its angle from upright.
  for (const leg of figure.legs) leg.ankle.rotation.x = -(leg.hip.rotation.x + leg.knee.rotation.x);
  for (const arm of figure.arms) {
    arm.pole.rotation.x = arm.poleAim - figure.body.rotation.x - arm.shoulder.rotation.x - arm.elbow.rotation.x;
  }
}
