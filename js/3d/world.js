// The 3D world of a course, built from what the game already knows about it: the ground from the heights, the
// trails from the trail network, the forest, the open land and the lakes from the map's colours, and the
// controls, the start and the finish from the course. A place's look (the kind of trees, how dense) comes from
// its profile (places.js). Map pixel (x, y) is world (x · m, height, y · m), m the meters per pixel: north is -z.
import * as THREE from '../vendor/three.min.js';
import { photoTexture, ATLAS, TREE_DETAIL_METERS, treeAtlas, linear, windInTrees, glintingSnow, snowSurface, valueNoise, treeShadowMaterial, shadowStrip, roundedBox, madeMaterials } from './look.js';
import { isWater } from '../water.js';
import { TrailType } from '../course.js';
import { isBlack, readBlackPrint, findBridges } from './mapFeatures.js';

/** The heights are shown this many times as steep as they are, so a slope of 8 % looks like one. */
const VERTICAL = 1.7;
/** The ground's mesh has a corner every this many meters. */
const GROUND_STEP = 3;
/** Lakes are flat, this far (m) below the lowest of their shore. */
const LAKE_DROP = 0.4;
/** A lake has at least this many pixels well inside it (as in water.js): not a stream or a marsh dash. */
const LAKE_INNER = 6;
/** The width (m) of the trails: wide and narrow. */
const WIDE_METERS = 5;
const NARROW_METERS = 1.3;
/** Trees keep this far (m) from where one skis fast on a trail, with their branches too. */
const TREE_TRAIL_ROOM = 0.3;
/** On maps larger than this (m²) the forest is thinned. The forest is made only where one can see it (see forest), so all maps so far have it as dense as their ground says. */
const FULL_FOREST_AREA = 40e6;
/** The trees are in squares of this size (m), so those out of sight are not drawn. */
const CHUNK_METERS = 120;
/** No trees this near (m) a power line. */
const POWER_LINE_CLEARING = 7;
/** Marks a straight line, `half` pixels to each side, with `value`. */
function paintLine(mask, width, height, line, half, value) {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  const r = Math.ceil(half);
  for (let s = 0; s <= length; s += 0.5) {
    const cx = line.x1 + (line.x2 - line.x1) * s / length;
    const cy = line.y1 + (line.y2 - line.y1) * s / length;
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy > half * half) continue;
        const x = Math.round(cx + dx);
        const y = Math.round(cy + dy);
        if (x >= 0 && y >= 0 && x < width && y < height) mask[y * width + x] = value;
      }
    }
  }
}

/** What the map shows at a pixel, for the ground and the trees. */
const Ground = { FOREST: 0, OPEN: 1, ROUGH_OPEN: 2, SLOW: 3, WALK: 4, FIGHT: 5, MARSH: 6, WATER: 7, PAVED: 8,
  BUILDING: 9, LINE: 10, YARD: 11, GRAVEL: 12 };

/**
 * The small things on the ground (meters between them, by Ground; none where left out): young trees (the
 * undergrowth of dense forest, and on clear-cuts and open land), stumps (clear-cuts) and tufts of grass, sedge
 * and heather through the snow (open land and marshes).
 */
const UNDERGROWTH = {
  [Ground.FOREST]: { young: 20 },
  [Ground.OPEN]: { young: 15, stump: 11, tuft: 6 },
  [Ground.ROUGH_OPEN]: { young: 9, stump: 16, tuft: 6 },
  [Ground.SLOW]: { young: 12 },
  [Ground.WALK]: { young: 7 },
  [Ground.FIGHT]: { young: 4.5 },
  [Ground.MARSH]: { tuft: 2.2, young: 16 },
  [Ground.YARD]: { young: 30 },
};

/**
 * What a map colour is, by the orienteering map standards (ISOM / ISSkiOM): white forest, yellow open land (full
 * yellow open, light yellow rough open with scattered trees), green slow to fight, blue water and marsh, brown
 * paved areas and roads, olive green private land (gardens round houses), black buildings and lines.
 */
function classify(r, g, b) {
  if (r > 236 && g > 236 && b > 236) return Ground.FOREST;
  if (isWater(r, g, b)) return g - r > 100 && r < 150 ? Ground.WATER : Ground.MARSH;
  if (isBlack(r, g, b)) return Ground.BUILDING;
  // Olive green: private land, gardens.
  if (b < 90 && r > 90 && g > r && g - r < 60 && g < 200) return Ground.YARD;
  // Brown fill: a paved area, or a road between its black edges.
  if (r > 200 && r - g > 45 && g - b < 40 && b > 100 && g > 120) return Ground.PAVED;
  // The purple course print, brown contours, the green trail lines: lines over the ground, not ground.
  if (b > 200 && r > 120 && g < r - 25) return Ground.LINE;
  if (r > 150 && g < 140 && b < 90 && r - g > 50) return Ground.LINE;
  if (g > r + 50 && g > b + 20 && r < 60) return Ground.LINE;
  if (r > 230 && g > 160 && g < 215 && b < 170) return Ground.OPEN;
  if (r > 230 && g > 200 && b > 150 && b < 236) return Ground.ROUGH_OPEN;
  if (g > r + 25 && g > b + 25) return g > 225 ? Ground.SLOW : g > 190 ? Ground.WALK : Ground.FIGHT;
  if (Math.abs(r - g) < 20 && Math.abs(g - b) < 20 && r < 200) return Ground.PAVED;
  if (r > 180 && g > 130 && b > 100 && r - b > 40) return Ground.ROUGH_OPEN;
  return Ground.LINE;
}

/**
 * Builds the world. Returns { group (all of it, to add to a scene), heightAt(xPx, yPx) in world meters, dispose }.
 */
export function buildWorld(course, profile) {
  const m = course.metersPerPixel;
  const width = course.width;
  const height = course.height;
  const rgba = mapPixels(course);
  // The ground at each pixel, lines (contours, trail lines, the course) read as the ground round them.
  const ground = new Uint8Array(width * height);
  for (let i = 0; i < ground.length; i++) ground[i] = classify(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  // The black print: buildings stay, roads drawn in black are paved, other black lines are the ground round them.
  const print = readBlackPrint(rgba, width, height, m);
  for (let i = 0; i < ground.length; i++) if (ground[i] === Ground.BUILDING && !print.building[i]) ground[i] = Ground.LINE;
  fillLines(ground, width, height);
  // A solid black line is a road: a gravel road with some snow on it (going on it is as off the trails).
  for (const road of print.roads) paintLine(ground, width, height, road, road.half + 1, Ground.GRAVEL);
  for (let i = 0; i < ground.length; i++) if (print.road[i]) ground[i] = Ground.GRAVEL;
  // Under power lines the forest is cleared.
  const cleared = new Uint8Array(width * height);
  for (const line of print.powerLines) paintLine(cleared, width, height, line, POWER_LINE_CLEARING / m, 1);
  const lakes = findLakes(ground, width, height);
  marshes(ground, lakes, width, height);

  const group = new THREE.Group();
  const disposables = [];
  const keep = (thing) => { disposables.push(thing); return thing; };
  const heights = groundHeights(course, lakes, width, height);
  const trails = trailsOf(course, m);
  // Deep snow off the trails: the ground raised by the snow on it, in drifts (fractal noise); the trails are
  // the snow packed down, in a shallow trough.
  deepSnow(heights, course, ground, lakes, trails.kinds, m, width, height);
  // Bridges (the map's brackets where trails cross): the trail under goes down in a cutting, the one on top
  // stays at the ground's height (atTop), over a bridge.
  const bridges = findBridges(rgba, width, height, m, course.graph, print.building);
  const atTop = digUnderBridges(heights, bridges, course, trails.kinds, m);
  const heightAt = (x, y) => heights.at(x, y);
  // The heights for the shaders (the shadows lie on the snow): one value at each corner of the ground's grid.
  const heightMap = new THREE.DataTexture(heights.grid, heights.columns, heights.rows, THREE.RedFormat, THREE.FloatType);
  heightMap.needsUpdate = true;
  keep(heightMap);
  const ground3d = { heightMap, columns: heights.columns, rows: heights.rows, stepMeters: heights.step * m };

  // The ground: snow, with the map's open land, lakes and roads a little different.
  const groundTexture = keep(groundImage(ground, lakes, course.trailTypes, width, height, profile));
  const groundMesh = groundMeshFrom(heights, width, height, m, keep);
  const snowMaterial = keep(new THREE.MeshLambertMaterial({ map: groundTexture }));
  // The snow's surface: fine wind-blown ripples and dimples (a picture of fractal noise, as normals).
  snowSurface(snowMaterial, width * m, height * m, keep);
  glintingSnow(snowMaterial);
  groundMesh.material = snowMaterial;
  // The big meshes (the ground, the trails, the groomed areas, the houses) are cut in squares, so that only the
  // squares in front of the skier and near enough are drawn, not the whole map behind and far away.
  group.add(chunked(groundMesh, keep));

  group.add(chunkedAll(groomedAreas(course, heightAt, m, width, height, keep), keep));
  const onTop = new Set(bridges.flatMap((b) => b.over));
  group.add(chunkedAll(trailMeshes(course, (number) => (onTop.has(number) ? atTop : heightAt), m, keep, trails.kinds), keep));
  group.add(bridgeModels(bridges, course, trails.kinds, heightAt, atTop, m, keep));
  // The fences: those read with the long lines now, the rest (shorter, weaker lines) when the computer has time,
  // a little at a time, added as they are found. Their materials are made now (with a placeholder each, so that
  // their programs are made at the start too, not when a fence first comes in sight).
  const fenceLook = {
    wood: keep(new THREE.MeshLambertMaterial({ vertexColors: true })),
    wire: keep(new THREE.LineBasicMaterial({ color: 0x4a4d52 })),
  };
  const fences = new THREE.Group();
  fences.add(...fencePlaceholders(fenceLook, keep));
  fences.add(chunkedAll(fenceModels(print.fences, heightAt, m, keep, fenceLook), keep));
  group.add(fences);
  let stopped = false;
  const idle = window.requestIdleCallback ?? ((f) => setTimeout(() => f({ timeRemaining: () => 6 }), 100));
  const moreFences = (deadline) => {
    if (stopped || !print.moreFences) return;
    const { found, done } = print.moreFences(() => deadline.timeRemaining() > 4);
    // (Done: what it kept of the map, for reading it, let go.)
    if (done) print.moreFences = null;
    if (found.length) {
      print.fences.push(...found);
      fences.add(chunkedAll(fenceModels(found, heightAt, m, keep, fenceLook), keep));
    }
    if (!done) idle(moreFences);
  };
  idle(moreFences);
  const trees = forest(course, ground, cleared, heightAt, m, width, height, profile, keep, trails.kinds, ground3d);
  group.add(trees);
  group.add(chunkedAll(houses(print.buildings, heightAt, m, width, keep), keep));
  group.add(powerLines(print.powerLines, heightAt, m, keep));
  group.add(courseMarks(course, heightAt, m, keep));

  return {
    group,
    heightAt,
    /** The far trees' pictures, drawn from the near ones (see forest): with the renderer, once it is made. */
    bakeFarTrees: trees.userData.bakeFarTrees,
    /** Each frame: the trees near the eye drawn in full, those further off simpler (see forest). */
    updateDetail: trees.userData.updateDetail,
    /** A tree near the eye and in sight, for snow falling from it (see forest), or null. */
    treeNear: trees.userData.treeNear,
    /** The heights for shaders (see treeShadowMaterial). */
    ground3d,
    /** The ground under a place on the map, as the trails are drawn (a TrailType, see trailsOf). */
    trailUnder: trails.under,
    /** The skier's ground: on a bridge or under it, by the way the skier came to it (see skierGround). */
    skierGround: skierGround(bridges, heightAt, atTop, m),
    /** What was read off the map (for tests): the bridges and fences. */
    found: { bridges, fences: print.fences },
    /**
     * The photographs in (look.js loadPhotos): the snow's surface off the trails from a photographed one (its
     * bumps, and how rough it is, for its sheen in the low sun).
     */
    usePhotos(all) {
      if (stopped || !all.snowNormal) return;
      const bumps = keep(photoTexture(all.snowNormal, { colour: false }));
      bumps.repeat.set(width * m / 3, height * m / 3);
      snowMaterial.normalMap = bumps;
      snowMaterial.normalScale.set(0.75, 0.75);
      if (all.snowRough) {
        snowMaterial.userData.sheen.rough.value = keep(photoTexture(all.snowRough, { colour: false }));
        snowMaterial.userData.sheen.on.value = 1;
      }
    },
    dispose() {
      stopped = true;
      print.moreFences = null;
      for (const d of disposables) d.dispose();
    },
  };
}

function mapPixels(course) {
  const canvas = document.createElement('canvas');
  canvas.width = course.width;
  canvas.height = course.height;
  const g = canvas.getContext('2d', { willReadFrequently: true });
  g.drawImage(course.map, 0, 0);
  return g.getImageData(0, 0, course.width, course.height).data;
}

/** Each line pixel gets the ground most common round it (out to 4 pixels), so a contour is the forest it is in. */
function fillLines(ground, width, height) {
  const copy = ground.slice();
  const counts = new Uint16Array(16);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (copy[i] !== Ground.LINE) continue;
      counts.fill(0);
      for (let r = 1; r <= 4; r++) {
        for (let dy = -r; dy <= r; dy++) {
          for (let dx = -r; dx <= r; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== r) continue;
            const nx = x + dx;
            const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const c = copy[ny * width + nx];
            if (c !== Ground.LINE) counts[c]++;
          }
        }
        let best = -1;
        for (let c = 0; c < 16; c++) if (counts[c] > 0 && (best < 0 || counts[c] > counts[best])) best = c;
        if (best >= 0) { ground[i] = best; break; }
      }
      if (ground[i] === Ground.LINE) ground[i] = Ground.FOREST;
    }
  }
}

/**
 * Marshes: blue that is not a lake (the map's thin blue stripes) is marsh, and so is the white between the stripes,
 * where the marsh's stripes are all round.
 */
function marshes(ground, lakes, width, height) {
  for (let i = 0; i < ground.length; i++) if (ground[i] === Ground.WATER && lakes.label[i] < 0) ground[i] = Ground.MARSH;
  // How much marsh there is in each 9 × 9 square round a pixel (summed-area table).
  const sums = new Int32Array((width + 1) * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += ground[y * width + x] === Ground.MARSH ? 1 : 0;
      sums[(y + 1) * (width + 1) + x + 1] = sums[y * (width + 1) + x + 1] + row;
    }
  }
  const R = 4;
  const turn = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (ground[i] !== Ground.FOREST) continue;
      const x0 = Math.max(0, x - R); const x1 = Math.min(width, x + R + 1);
      const y0 = Math.max(0, y - R); const y1 = Math.min(height, y + R + 1);
      const marsh = sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1] - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0];
      if (marsh > (x1 - x0) * (y1 - y0) * 0.22) turn.push(i);
    }
  }
  for (const i of turn) ground[i] = Ground.MARSH;
}

/** The lakes: pieces of water with some of it well inside. Returns a label per pixel (-1 none) and the count. */
function findLakes(ground, width, height) {
  const n = width * height;
  const label = new Int32Array(n).fill(-1);
  const stack = new Int32Array(n);
  let count = 0;
  for (let s = 0; s < n; s++) {
    if (ground[s] !== Ground.WATER || label[s] !== -1) continue;
    const piece = [];
    let top = 0;
    stack[top++] = s;
    label[s] = -2;
    while (top > 0) {
      const i = stack[--top];
      piece.push(i);
      const x = i % width;
      for (const k of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (k >= 0 && k < n && ground[k] === Ground.WATER && label[k] === -1) { label[k] = -2; stack[top++] = k; }
      }
    }
    let inner = 0;
    for (const i of piece) {
      if (label[i - 2] === -2 && label[i + 2] === -2 && label[i - 2 * width] === -2 && label[i + 2 * width] === -2) inner++;
    }
    const id = inner >= LAKE_INNER ? count++ : -3;
    for (const i of piece) label[i] = id;
  }
  for (let i = 0; i < n; i++) if (label[i] < 0) label[i] = -1;
  return { label, count };
}

/**
 * The height (m) everywhere, smoothed, with the lakes flat. Heights are kept on a grid of GROUND_STEP meters and
 * read between its corners. 0 is the course's lowest point.
 */
function groundHeights(course, lakes, width, height) {
  const m = course.metersPerPixel;
  const step = GROUND_STEP / m;
  const columns = Math.ceil((width - 1) / step) + 1;
  const rows = Math.ceil((height - 1) / step) + 1;
  let grid = new Float32Array(columns * rows);
  const known = course.elevation != null;
  let fallback = 0;
  if (known) {
    const valid = course.elevation.heights.filter((v) => v != null);
    fallback = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : 0;
  }
  const raw = (x, y) => {
    if (!known) return 0;
    const e = course.elevation;
    const cx = Math.min(Math.max(x, 0), (e.columns - 1) * e.cell - 0.01);
    const cy = Math.min(Math.max(y, 0), (e.rows - 1) * e.cell - 0.01);
    const v = course.heightAt(cx, cy);
    return (Number.isNaN(v) ? fallback : v) * VERTICAL;
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) grid[r * columns + c] = raw(c * step, r * step);
  }
  // Smoothed twice, so the ground has no creases from the coarse heights.
  for (let pass = 0; pass < 2; pass++) {
    const next = new Float32Array(grid.length);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < columns; c++) {
        let sum = 0;
        let n = 0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const rr = r + dr;
            const cc = c + dc;
            if (rr < 0 || cc < 0 || rr >= rows || cc >= columns) continue;
            sum += grid[rr * columns + cc];
            n++;
          }
        }
        next[r * columns + c] = sum / n;
      }
    }
    grid = next;
  }
  // The lakes: flat at their lowest shore.
  const level = new Float32Array(lakes.count).fill(Infinity);
  const cornerLake = new Int32Array(columns * rows).fill(-1);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const x = Math.min(width - 1, Math.round(c * step));
      const y = Math.min(height - 1, Math.round(r * step));
      const lake = lakes.label[y * width + x];
      cornerLake[r * columns + c] = lake;
      if (lake >= 0) level[lake] = Math.min(level[lake], grid[r * columns + c]);
    }
  }
  for (let i = 0; i < grid.length; i++) if (cornerLake[i] >= 0) grid[i] = level[cornerLake[i]] - LAKE_DROP;
  let lowest = Infinity;
  for (const v of grid) lowest = Math.min(lowest, v);
  for (let i = 0; i < grid.length; i++) grid[i] -= lowest;
  return {
    columns, rows, step, grid,
    at(x, y) {
      const gx = Math.min(Math.max(x / step, 0), columns - 1.001);
      const gy = Math.min(Math.max(y / step, 0), rows - 1.001);
      const c = Math.floor(gx);
      const r = Math.floor(gy);
      const tx = gx - c;
      const ty = gy - r;
      const h = (cc, rr) => grid[rr * columns + cc];
      return (h(c, r) * (1 - tx) + h(c + 1, r) * tx) * (1 - ty) + (h(c, r + 1) * (1 - tx) + h(c + 1, r + 1) * tx) * ty;
    },
  };
}

/**
 * Deep snow: off the trails the ground lies under some 0.2 to 0.7 m of snow, in drifts and soft mounds (fractal
 * noise in three sizes), going down to the trails over a few meters (they are the snow packed down), and to the
 * roads (ploughed). Adds to the ground's heights.
 */
function deepSnow(heights, course, ground, lakes, kinds, m, width, height) {
  const { columns, rows, step, grid } = heights;
  const cellMeters = step * m;
  const out = new Float32Array(columns * rows).fill(1e6);
  const t = course.trailTypes;
  const at = (c, r) => {
    const x = Math.min(width - 1, Math.round(c * step));
    const y = Math.min(height - 1, Math.round(r * step));
    return y * width + x;
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = at(c, r);
      const g = ground[i];
      if (t[i] === 3 || t[i] === 4 || g === Ground.PAVED || g === Ground.GRAVEL || g === Ground.BUILDING) out[r * columns + c] = 0;
    }
  }
  const half = { wide: WIDE_METERS / 2 + 1, scooter: SCOOTER_METERS / 2, narrow: NARROW_METERS / 2 };
  course.graph.edges.forEach((edge, number) => {
    const side = half[kinds[number]] ?? NARROW_METERS / 2;
    const pts = edge.points;
    for (let k = 0; k < pts.length; k++) {
      const p = pts[k];
      const q = pts[k + 1] ?? p;
      const steps = Math.max(1, Math.ceil(Math.hypot(q.x - p.x, q.y - p.y) / (step / 2)));
      for (let j = 0; j < steps; j++) {
        const x = p.x + (q.x - p.x) * j / steps;
        const y = p.y + (q.y - p.y) * j / steps;
        const c0 = Math.round(x / step);
        const r0 = Math.round(y / step);
        for (let r = r0 - 2; r <= r0 + 2; r++) {
          for (let c = c0 - 2; c <= c0 + 2; c++) {
            if (r < 0 || c < 0 || r >= rows || c >= columns) continue;
            const d = Math.max(0, Math.hypot(c * step - x, r * step - y) * m - side);
            if (d < out[r * columns + c]) out[r * columns + c] = d;
          }
        }
      }
    }
  });
  // How far each corner is from the nearest trail's side (meters): out from the corners near a trail.
  const diagonal = cellMeters * Math.SQRT2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * columns + c;
      let v = out[i];
      if (c > 0) v = Math.min(v, out[i - 1] + cellMeters);
      if (r > 0) {
        v = Math.min(v, out[i - columns] + cellMeters);
        if (c > 0) v = Math.min(v, out[i - columns - 1] + diagonal);
        if (c < columns - 1) v = Math.min(v, out[i - columns + 1] + diagonal);
      }
      out[i] = v;
    }
  }
  for (let r = rows - 1; r >= 0; r--) {
    for (let c = columns - 1; c >= 0; c--) {
      const i = r * columns + c;
      let v = out[i];
      if (c < columns - 1) v = Math.min(v, out[i + 1] + cellMeters);
      if (r < rows - 1) {
        v = Math.min(v, out[i + columns] + cellMeters);
        if (c < columns - 1) v = Math.min(v, out[i + columns + 1] + diagonal);
        if (c > 0) v = Math.min(v, out[i + columns - 1] + diagonal);
      }
      out[i] = v;
    }
  }
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * columns + c;
      const x = c * cellMeters;
      const z = r * cellMeters;
      const d = out[i];
      if (d <= SNOW_FLAT_METERS) continue;
      // Beside a trail the snow lies level with it (its banks are the trail's own), then rises to the deep
      // snow round it: the trail lies down in a trough.
      const f = Math.min(1, (d - SNOW_FLAT_METERS) / 3.2);
      const share = f * f * (3 - 2 * f);
      // Drifts some 40 m across, with mounds of 20 and 10 m in them (the noise's octaves); the small ripples are
      // in the snow's surface (snowSurface). On a lake, thinner and flatter.
      const lake = lakes.label[at(c, r)] >= 0;
      // Off the trails a little bumpy too (some 7 m across, a hand high), as untouched snow on uneven ground.
      const depth = lake ? 0.08 + 0.12 * valueNoise(x / 25, z / 25, 3)
        : 0.25 + 0.55 * valueNoise(x / 40, z / 40, 1) + 0.32 * (smoothNoise(x / 7, z / 7) - 0.5)
          + 0.12 * (smoothNoise(x / 4.5 + 17.3, z / 4.5 + 5.1) - 0.5);
      grid[i] += depth * share;
    }
  }
}

/** The snow lies level with a trail this far (m) out from its side, beyond its banks; deeper further out. */
const SNOW_FLAT_METERS = 1.8;

/** One octave of smooth value noise, from 0 to 1 (cheaper than valueNoise's three). */
function smoothNoise(x, y) {
  const hash = (i, j) => {
    let h = (i * 374761393 + j * 668265263 + 1013904223) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const i = Math.floor(x);
  const j = Math.floor(y);
  let tx = x - i;
  let ty = y - j;
  tx = tx * tx * (3 - 2 * tx);
  ty = ty * ty * (3 - 2 * ty);
  const a = hash(i, j) + (hash(i + 1, j) - hash(i, j)) * tx;
  const b = hash(i, j + 1) + (hash(i + 1, j + 1) - hash(i, j + 1)) * tx;
  return a + (b - a) * ty;
}

/** The size of the squares the big meshes are cut in (m): small enough that most are out of sight. */
const DRAW_CHUNK_METERS = 80;

/**
 * A mesh cut in squares (DRAW_CHUNK_METERS) by where its triangles are: a group of meshes sharing the
 * vertices, each with its own triangles and its own bounds, so the renderer leaves out those behind the camera
 * or beyond its far end.
 */
function chunked(mesh, keep) {
  const g = mesh.geometry;
  const pos = g.attributes.position;
  if (!pos || pos.count === 0) return mesh;
  const index = g.index ? g.index.array : null;
  const triangles = index ? index.length / 3 : pos.count / 3;
  const buckets = new Map();
  for (let t = 0; t < triangles; t++) {
    const a = index ? index[t * 3] : t * 3;
    const b = index ? index[t * 3 + 1] : t * 3 + 1;
    const c = index ? index[t * 3 + 2] : t * 3 + 2;
    const cx = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3;
    const cz = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
    const key = `${Math.floor(cx / DRAW_CHUNK_METERS)},${Math.floor(cz / DRAW_CHUNK_METERS)}`;
    let list = buckets.get(key);
    if (!list) buckets.set(key, list = []);
    list.push(a, b, c);
  }
  if (buckets.size <= 1) return mesh;
  const group = new THREE.Group();
  const box = new THREE.Box3();
  const v = new THREE.Vector3();
  for (const list of buckets.values()) {
    const part = keep(new THREE.BufferGeometry());
    for (const name of Object.keys(g.attributes)) part.setAttribute(name, g.attributes[name]);
    part.setIndex(new THREE.BufferAttribute(new Uint32Array(list), 1));
    box.makeEmpty();
    for (const i of list) box.expandByPoint(v.fromBufferAttribute(pos, i));
    part.boundingBox = box.clone();
    part.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const piece = new THREE.Mesh(part, mesh.material);
    piece.renderOrder = mesh.renderOrder;
    group.add(piece);
  }
  return group;
}

/** Every plain mesh in a group cut in squares (see chunked). */
function chunkedAll(group, keep) {
  for (const child of [...group.children]) {
    if (!child.isMesh || child.isInstancedMesh) continue;
    const parts = chunked(child, keep);
    if (parts === child) continue;
    group.remove(child);
    group.add(parts);
  }
  return group;
}

function groundMeshFrom(heights, width, height, m, keep) {
  const { columns, rows, step, grid } = heights;
  const positions = new Float32Array(columns * rows * 3);
  const uvs = new Float32Array(columns * rows * 2);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * columns + c;
      const x = Math.min(c * step, width - 1);
      const y = Math.min(r * step, height - 1);
      positions[i * 3] = x * m;
      positions[i * 3 + 1] = grid[i];
      positions[i * 3 + 2] = y * m;
      uvs[i * 2] = (x + 0.5) / width;
      uvs[i * 2 + 1] = 1 - (y + 0.5) / height;
    }
  }
  const index = new Uint32Array((columns - 1) * (rows - 1) * 6);
  let k = 0;
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < columns - 1; c++) {
      const a = r * columns + c;
      const b = a + 1;
      const d = a + columns;
      const e = d + 1;
      index[k++] = a; index[k++] = d; index[k++] = b;
      index[k++] = b; index[k++] = d; index[k++] = e;
    }
  }
  const geometry = keep(new THREE.BufferGeometry());
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geometry.setIndex(new THREE.BufferAttribute(index, 1));
  geometry.computeVertexNormals();
  return new THREE.Mesh(geometry);
}

/** The ground's picture is at most this many pixels on its longest side (graphics cards take 8192 at most). */
const GROUND_IMAGE_MAX = 6144;

/**
 * The ground's picture, twice the map's size (less on a large map): snow, with a little of the map's ground
 * showing through.
 */
function groundImage(ground, lakes, trailTypes, width, height, profile) {
  const scale = Math.min(2, GROUND_IMAGE_MAX / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  // The map's column under each column of the picture.
  const columns = new Int32Array(canvas.width);
  for (let x = 0; x < canvas.width; x++) columns[x] = Math.min(width - 1, Math.floor(x / scale));
  const g = canvas.getContext('2d');
  const image = g.createImageData(canvas.width, canvas.height);
  const out = image.data;
  const snow = profile.snow;
  // Quick random numbers (xorshift), from 0 to 1.
  let seed = 2463534242;
  const random = () => {
    seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5;
    return (seed >>> 0) / 4294967296;
  };
  for (let y = 0; y < canvas.height; y++) {
    const row = Math.min(height - 1, Math.floor(y / scale)) * width;
    for (let x = 0; x < canvas.width; x++) {
      const i = row + columns[x];
      let c = snow.forest;
      if (lakes.label[i] >= 0) c = snow.lake;
      else if (ground[i] === Ground.OPEN || ground[i] === Ground.ROUGH_OPEN) c = snow.open;
      else if (ground[i] === Ground.YARD) c = snow.yard;
      else if (ground[i] === Ground.MARSH) {
        // A marsh: flat, a little blue-grey, in long thin stripes as on the map.
        c = snow.marsh;
        if ((y >> 1) % 5 === 0) c = snow.marshStripe;
      }
      else if (ground[i] === Ground.PAVED || ground[i] === Ground.BUILDING) c = snow.road;
      else if (ground[i] === Ground.GRAVEL) {
        // Gravel through thin, packed snow: brown-grey, flecked with white, two wheel tracks a little darker.
        c = random() < 0.35 ? snow.forest : snow.gravel;
      }
      const t = trailTypes[i];
      let n = (random() - 0.5) * 10;
      if (t === 3 || t === 4) {
        // The green grid on the map: a large groomed bed of snow, packed, with the groomer's long faint stripes.
        c = snow.groomed;
      } else if (t === 1 || t === 2) {
        c = snow.trailEdge;
      }
      const o = (y * canvas.width + x) * 4;
      out[o] = c[0] + n;
      out[o + 1] = c[1] + n;
      out[o + 2] = c[2] + n;
      out[o + 3] = 255;
    }
  }
  g.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 16;
  return texture;
}

/**
 * Corduroy, as a groomer leaves it: fine ridges along the way it went (v), some 3 cm apart, a little uneven, drawn
 * on a canvas from x0 to x1 (pixels across) with `ridges` ridges.
 */
function drawCorduroy(g, x0, x1, height, ridges, contrast = 14) {
  const width = x1 - x0;
  const period = width / ridges;
  for (let x = x0; x < x1; x++) {
    const phase = ((x - x0) % period) / period;
    // A ridge: light on the side the sun is, a shadow in the groove.
    const light = Math.cos(phase * Math.PI * 2);
    const shade = Math.round(228 + light * contrast);
    g.fillStyle = `rgb(${shade - 6}, ${shade}, ${Math.min(255, shade + 10)})`;
    g.fillRect(x, 0, 1, height);
  }
  // Here and there the ridges are a little broken, and the snow a little uneven.
  for (let k = 0; k < width * height / 900; k++) {
    g.fillStyle = `rgba(${Math.random() < 0.5 ? '255, 255, 255' : '190, 200, 215'}, ${0.1 + Math.random() * 0.15})`;
    g.fillRect(x0 + Math.random() * width, Math.random() * height, 2 + Math.random() * 6, 3 + Math.random() * 20);
  }
}

/**
 * A wide trail's look, u across and v along: groomed corduroy across the trail, as a real ski trail, and loose
 * white snow on the banks at the sides (u < 0.16 and u > 0.84).
 */
function wideTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 512;
  const g = canvas.getContext('2d');
  g.fillStyle = '#f3f6f9';
  g.fillRect(0, 0, 1024, 512);
  // The trail (u 0.2 to 0.8, the 5 m between the banks): some 150 ridges, about 3 cm apart.
  drawCorduroy(g, 205, 819, 512, 150);
  // The banks: white, loose snow, going over softly into the groomed snow.
  const bank = g.createLinearGradient(0, 0, 1024, 0);
  bank.addColorStop(0, '#fbfcfe');
  bank.addColorStop(0.15, '#f6f8fb');
  bank.addColorStop(0.205, 'rgba(240, 244, 248, 0)');
  bank.addColorStop(0.795, 'rgba(240, 244, 248, 0)');
  bank.addColorStop(0.85, '#f6f8fb');
  bank.addColorStop(1, '#fbfcfe');
  g.fillStyle = bank;
  g.fillRect(0, 0, 1024, 512);
  return repeatingTexture(canvas);
}

/** Groomed corduroy for the green grid's large groomed areas: 4 m across (one groomer's width), 2 m along. */
function groomedTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const g = canvas.getContext('2d');
  drawCorduroy(g, 0, 512, 256, 128, 22);
  // The seam between two passes of the groomer.
  g.fillStyle = 'rgba(196, 206, 220, 0.9)';
  g.fillRect(0, 0, 4, 256);
  // A classic track set in the middle of each pass (the texture is 4 m wide: 128 px a meter), two grooves 17 cm
  // out from the middle, so the area is seen as trails from afar too.
  for (const middle of [256 - 22, 256 + 22]) {
    const groove = g.createLinearGradient(middle - 6, 0, middle + 6, 0);
    groove.addColorStop(0, 'rgba(150, 165, 185, 0)');
    groove.addColorStop(0.3, 'rgba(150, 165, 185, 0.75)');
    groove.addColorStop(0.7, 'rgba(185, 198, 214, 0.75)');
    groove.addColorStop(1, 'rgba(185, 198, 214, 0)');
    g.fillStyle = groove;
    g.fillRect(middle - 6, 0, 12, 256);
  }
  const texture = repeatingTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  return texture;
}

/**
 * The green grid on the map: large groomed areas (at a stadium, a finish), corduroy all over them. Each area is
 * groomed along its longest way.
 */
function groomedAreas(course, heightAt, m, width, height, keep) {
  const group = new THREE.Group();
  const types = course.trailTypes;
  const step = 1.5 / m;
  const columns = Math.floor(width / step);
  const rows = Math.floor(height / step);
  const cellOf = (c, r) => {
    const x = Math.min(width - 1, Math.floor((c + 0.5) * step));
    const y = Math.min(height - 1, Math.floor((r + 0.5) * step));
    const t = types[y * width + x];
    return t === 3 || t === 4;
  };
  const groomed = new Uint8Array(columns * rows);
  for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) groomed[r * columns + c] = cellOf(c, r) ? 1 : 0;
  // The areas, one by one.
  const label = new Int32Array(columns * rows).fill(-1);
  const positions = [];
  const uvs = [];
  for (let s = 0; s < groomed.length; s++) {
    if (!groomed[s] || label[s] >= 0) continue;
    const cells = [];
    const stack = [s];
    label[s] = s;
    while (stack.length) {
      const i = stack.pop();
      cells.push(i);
      const c = i % columns;
      for (const k of [c > 0 ? i - 1 : -1, c < columns - 1 ? i + 1 : -1, i - columns, i + columns]) {
        if (k >= 0 && k < groomed.length && groomed[k] && label[k] < 0) { label[k] = s; stack.push(k); }
      }
    }
    if (cells.length < 6) continue;
    // The area's longest way, from how its cells spread.
    let sx = 0; let sy = 0;
    for (const i of cells) { sx += i % columns; sy += Math.floor(i / columns); }
    const cx = sx / cells.length; const cy = sy / cells.length;
    let xx = 0; let yy = 0; let xy = 0;
    for (const i of cells) {
      const dx = (i % columns) - cx; const dy = Math.floor(i / columns) - cy;
      xx += dx * dx; yy += dy * dy; xy += dx * dy;
    }
    const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
    const ux = Math.cos(angle); const uy = Math.sin(angle);
    for (const i of cells) {
      const c = i % columns;
      const r = (i - c) / columns;
      const corner = (cc, rr) => {
        const x = cc * step;
        const y = rr * step;
        const X = x * m;
        const Z = y * m;
        positions.push(X, heightAt(x, y) + 0.03, Z);
        // u across the grooming (4 m a texture), v along it (2 m).
        uvs.push((-X * uy + Z * ux) / 4, (X * ux + Z * uy) / 2);
      };
      corner(c, r); corner(c, r + 1); corner(c + 1, r);
      corner(c + 1, r); corner(c, r + 1); corner(c + 1, r + 1);
    }
  }
  if (positions.length === 0) return group;
  const geometry = keep(new THREE.BufferGeometry());
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.computeVertexNormals();
  const material = keep(new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0, map: keep(groomedTexture()), polygonOffset: true,
    polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
  group.add(new THREE.Mesh(geometry, material));
  return group;
}

/** A narrow trail's look: soft, trodden snow, the snowmobile's and the skis' marks uneven in it. */
function narrowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 512;
  const g = canvas.getContext('2d');
  g.fillStyle = '#e9eef4';
  g.fillRect(0, 0, 128, 512);
  // Groomed too, as every trail: corduroy across it, softer and a little uneven over it.
  drawCorduroy(g, 14, 114, 512, 24);
  for (let k = 0; k < 260; k++) {
    const x = 20 + Math.random() * 88;
    const y = Math.random() * 512;
    const shade = 195 + Math.random() * 45;
    g.fillStyle = `rgba(${shade - 10}, ${shade}, ${shade + 14}, ${0.2 + Math.random() * 0.25})`;
    g.beginPath();
    g.ellipse(x, y, 2 + Math.random() * 5, 3 + Math.random() * 9, (Math.random() - 0.5) * 0.8, 0, Math.PI * 2);
    g.fill();
  }
  // Soft white edges.
  const edge = g.createLinearGradient(0, 0, 128, 0);
  edge.addColorStop(0, '#f8fafc');
  edge.addColorStop(0.18, 'rgba(248, 250, 252, 0)');
  edge.addColorStop(0.82, 'rgba(248, 250, 252, 0)');
  edge.addColorStop(1, '#f8fafc');
  g.fillStyle = edge;
  g.fillRect(0, 0, 128, 512);
  return repeatingTexture(canvas);
}

/** A snowmobile track's look: packed by the machine's belt, its ribs across, rough and uneven over it. */
function scooterTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 512;
  const g = canvas.getContext('2d');
  g.fillStyle = '#e6ebf2';
  g.fillRect(0, 0, 128, 512);
  drawCorduroy(g, 12, 116, 512, 22, 10);
  // The belt's ribs across the track, every few centimetres, broken and uneven.
  for (let y = 0; y < 512; y += 6) {
    g.fillStyle = `rgba(185, 196, 212, ${0.25 + Math.random() * 0.2})`;
    g.fillRect(16 + Math.random() * 6, y, 96 - Math.random() * 12, 2);
  }
  for (let k = 0; k < 220; k++) {
    const shade = 200 + Math.random() * 50;
    g.fillStyle = `rgba(${shade - 8}, ${shade}, ${shade + 12}, ${0.2 + Math.random() * 0.25})`;
    g.beginPath();
    g.ellipse(16 + Math.random() * 96, Math.random() * 512, 3 + Math.random() * 8, 2 + Math.random() * 6, 0, 0, Math.PI * 2);
    g.fill();
  }
  const edge = g.createLinearGradient(0, 0, 128, 0);
  edge.addColorStop(0, '#f8fafc');
  edge.addColorStop(0.14, 'rgba(248, 250, 252, 0)');
  edge.addColorStop(0.86, 'rgba(248, 250, 252, 0)');
  edge.addColorStop(1, '#f8fafc');
  g.fillStyle = edge;
  g.fillRect(0, 0, 128, 512);
  return repeatingTexture(canvas);
}

function repeatingTexture(canvas) {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapT = THREE.RepeatWrapping;
  texture.anisotropy = 16;
  return texture;
}

/**
 * The cross-sections of the trails: [meters to the side, meters up, u of the texture]. A wide trail is a ploughed
 * road with banks of snow at its sides; a narrow trail a soft track a little sunk in the snow.
 */
// Each point across a trail: [meters from the middle, height (m, from the snow's surface), u (across the
// texture), shade (light: the lips catch it, the floor's corners at the walls' feet are darker)]. The trails lie
// down in the snow, their floor below its surface, with a clear edge each side.
const WIDE_SECTION = [
  [-WIDE_METERS / 2 - 1.5, 0.03, 0, 1], [-WIDE_METERS / 2 - 0.7, 0.45, 0.06, 1.06], [-WIDE_METERS / 2 - 0.15, 0.16, 0.15, 0.84],
  [-WIDE_METERS / 2, 0.03, 0.2, 0.78], [-WIDE_METERS / 4, 0.05, 0.35, 0.97], [0, 0.06, 0.5, 1], [WIDE_METERS / 4, 0.05, 0.65, 0.97],
  [WIDE_METERS / 2, 0.03, 0.8, 0.78], [WIDE_METERS / 2 + 0.15, 0.16, 0.85, 0.84], [WIDE_METERS / 2 + 0.7, 0.45, 0.94, 1.06],
  [WIDE_METERS / 2 + 1.5, 0.03, 1, 1],
];
// A narrow trail lies down in the snow: its floor low, a clear edge each side where the snow stands up (a lip
// pushed up by the groomer), then down onto the snow round it.
const NARROW_SECTION = [
  [-NARROW_METERS / 2 - 0.65, 0.03, 0, 1], [-NARROW_METERS / 2 - 0.3, 0.3, 0.1, 1.07], [-NARROW_METERS / 2 - 0.06, 0.16, 0.18, 0.84],
  [-NARROW_METERS / 2 + 0.06, 0.03, 0.22, 0.74], [-NARROW_METERS / 4, 0.03, 0.35, 0.95], [0, 0.04, 0.5, 1],
  [NARROW_METERS / 4, 0.03, 0.65, 0.95], [NARROW_METERS / 2 - 0.06, 0.03, 0.78, 0.74], [NARROW_METERS / 2 + 0.06, 0.16, 0.82, 0.84],
  [NARROW_METERS / 2 + 0.3, 0.3, 0.9, 1.07], [NARROW_METERS / 2 + 0.65, 0.03, 1, 1],
];
/** The banks of a wide trail come down to nothing this near (m) a junction or an end, so one can get through. */
const BANK_FADE_METERS = 9;
/** A snowmobile track: about as wide as the machine, soft at the edges. */
const SCOOTER_METERS = 2.4;
const SCOOTER_SECTION = [
  [-SCOOTER_METERS / 2 - 0.6, 0.03, 0, 1], [-SCOOTER_METERS / 2 - 0.22, 0.26, 0.1, 1.06], [-SCOOTER_METERS / 2 + 0.05, 0.04, 0.16, 0.76],
  [-SCOOTER_METERS / 4, 0.04, 0.32, 0.96], [0, 0.05, 0.5, 1], [SCOOTER_METERS / 4, 0.04, 0.68, 0.96],
  [SCOOTER_METERS / 2 - 0.05, 0.04, 0.84, 0.76], [SCOOTER_METERS / 2 + 0.22, 0.26, 0.9, 1.06], [SCOOTER_METERS / 2 + 0.6, 0.03, 1, 1],
];

/** The trails: along the trail network's edges, wide or narrow as the map has them, each with its cross-section. */
function trailMeshes(course, heightFor, m, keep, kinds) {
  const part = () => ({ positions: [], uvs: [], shades: [], index: [] });
  const parts = { wide: part(), narrow: part(), scooter: part() };
  course.graph.edges.forEach((edge, number) => {
    if (edge.points.length < 2) return;
    const kind = kinds[number];
    const wide = kind === 'wide';
    const scooter = kind === 'scooter';
    const out = parts[kind];
    const heightAt = heightFor(number);
    const section = wide ? WIDE_SECTION : scooter ? SCOOTER_SECTION : NARROW_SECTION;
    // The smoothed line, each point with its distance along the trail.
    const pts = smoothLine(edge.points).map((p, k) => ({ x: p.x, y: p.y, along: edge.distances[k] * m }));
    const first = out.positions.length / 3;
    const total = pts[pts.length - 1].along;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[Math.max(0, k - 1)];
      const b = pts[Math.min(pts.length - 1, k + 1)];
      const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
      const nx = -(b.y - a.y) / length;
      const ny = (b.x - a.x) / length;
      const along = pts[k].along;
      const fromEnd = Math.min(along, total - along);
      // Smooth and even; a wide trail's banks shrink near the ends.
      const bank = wide ? Math.max(0, Math.min(1, fromEnd / BANK_FADE_METERS - 0.25)) : 1;
      for (const [side, up, u, shade] of section) {
        const isBank = wide && Math.abs(side) > WIDE_METERS / 2 + 0.1;
        const meters = side;
        const x = pts[k].x + nx * meters / m;
        const y = pts[k].y + ny * meters / m;
        let lift = up;
        if (isBank) lift = 0.05 + (up - 0.05) * bank;
        out.positions.push(x * m, heightAt(x, y) + lift, y * m);
        out.uvs.push(u, along / (wide ? 6 : 3));
        out.shades.push(isBank ? 1 + (shade - 1) * bank : shade);
      }
      if (k > 0) {
        const n = section.length;
        const row = first + (k - 1) * n;
        for (let j = 0; j < n - 1; j++) {
          const p = row + j;
          out.index.push(p, p + n, p + 1, p + 1, p + n, p + n + 1);
        }
      }
    }
  });
  const group = new THREE.Group();
  const offsets = { wide: -3, scooter: -2.5, narrow: -2 };
  for (const [kind, out] of Object.entries(parts)) {
    if (out.index.length === 0) continue;
    const geometry = keep(new THREE.BufferGeometry());
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(out.positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(out.uvs, 2));
    geometry.setAttribute('shade', new THREE.Float32BufferAttribute(out.shades, 1));
    geometry.setIndex(out.index);
    geometry.computeVertexNormals();
    const texture = kind === 'wide' ? wideTexture() : kind === 'scooter' ? scooterTexture() : narrowTexture();
    // Packed snow shines more than loose: the groomed wide trail most, a snowmobile's track least.
    const roughness = { wide: 0.5, narrow: 0.6, scooter: 0.74 }[kind];
    const material = keep(new THREE.MeshStandardMaterial({ roughness, metalness: 0, map: keep(texture),
      // Where trails meet, the wider one is drawn over the narrower one.
      polygonOffset: true, polygonOffsetFactor: offsets[kind], polygonOffsetUnits: offsets[kind],
      side: THREE.DoubleSide }));
    sunkInSnow(material);
    group.add(new THREE.Mesh(geometry, material));
  }
  return group;
}

/**
 * The shade across a trail (the lips and banks catch the light, the feet of its walls are darker), so its depth
 * shows whatever way the sun falls. (It lies on the snow, which is level with it beside it: see deepSnow.)
 */
function sunkInSnow(material) {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = 'attribute float shade;\nvarying float vShade;\n' + shader.vertexShader
      .replace('#include <project_vertex>', `#include <project_vertex>
        vShade = shade;`);
    shader.fragmentShader = 'varying float vShade;\n' + shader.fragmentShader
      .replace('#include <map_fragment>', '#include <map_fragment>\n  diffuseColor.rgb *= vShade;');
  };
  material.customProgramCacheKey = () => 'sunk-in-snow';
}

/** In 3D the skier is on a trail this far (m) out past its side as drawn, a little room each side. */
const TRAIL_ROOM_METERS = 0.8;

/**
 * The trails as the 3D world draws them: kinds[edge] ('wide', 'narrow', 'scooter'), and under(x, y), the kind of
 * ground under a place on the map: on a trail only within its drawn width (and TRAIL_ROOM_METERS), as one sees
 * it, not as wide as the map's line; an open ski area (the green grid) as a wide trail; else no trail.
 */
function trailsOf(course, m) {
  const edges = course.graph.edges;
  const kinds = edges.map((edge, number) => {
    let kind = course.trailKinds?.[number];
    if (!kind) {
      const mid = edge.points[Math.floor(edge.points.length / 2)];
      kind = course.trailAt(mid.x, mid.y).key === 'wide' ? 'wide' : 'narrow';
    }
    return kind;
  });
  const half = { wide: WIDE_METERS / 2, scooter: SCOOTER_METERS / 2, narrow: NARROW_METERS / 2 };
  const under = (x, y) => {
    const place = course.graph.nearest({ x, y });
    if (place) {
      const kind = kinds[place.edge];
      if (place.gap * m <= half[kind] + TRAIL_ROOM_METERS) return kind === 'narrow' ? TrailType.NARROW : TrailType.WIDE;
    }
    return course.isOpenSkiArea(x, y) ? TrailType.WIDE : TrailType.NONE;
  };
  return { kinds, under };
}

/**
 * A trail's line, smoothed: the network's points go from pixel to pixel, in steps; each point (but the ends, where
 * trails meet) is the average of those round it, so the band's sides are even.
 */
function smoothLine(points) {
  // Twice over a wider reach: the drawn lines go in steps of a pixel; the trails are smooth bends and straights.
  return smoothOnce(smoothOnce(points, 4), 4);
}

function smoothOnce(points, reach) {
  const n = points.length;
  return points.map((p, k) => {
    if (k === 0 || k === n - 1) return p;
    const r = Math.min(reach, k, n - 1 - k);
    let x = 0;
    let y = 0;
    for (let j = k - r; j <= k + r; j++) { x += points[j].x; y += points[j].y; }
    return { x: x / (2 * r + 1), y: y / (2 * r + 1) };
  });
}

/** How far a tree's branches reach out from its trunk, as a share of its height (treeGeometry, drawn 0.9 wide). */
function crownShare(kind) {
  return (kind === 'pine' ? 0.11 : 0.24) * 0.9 + 0.02;
}


/**
 * A tree, 1 m high, made of cards with the trees' picture on them (treeAtlas): a spruce of branches, each a card
 * with a painted branch (needles, twigs, snow on top), set round the trunk in tiers, drooping, longer towards the
 * bottom, each tier turned from the one below; a pine of a long trunk and a crown of tufts high up. About as
 * many triangles as a plain cone tree, but a tree to look at. Non-indexed, with uv and colours (white: the
 * picture's own, a little darker inside the crown).
 */
function treeGeometry(kind, keep, variant = 0) {
  let seed = 9173 + variant * 7919 + (kind === 'pine' ? 31 : 0);
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const positions = [];
  const normals = [];
  const uvs = [];
  const colors = [];
  /** A card: corners a, b, c, d (in turn), its picture's region, its normal, a shade at the inner (a, d) end. */
  const card = (a, b, c, d, [u0, v0, u1, v1], normal, inner = 1) => {
    const corner = [[a, u0, v0, inner], [b, u1, v0, 1], [c, u1, v1, 1], [d, u0, v1, inner]];
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const [q, u, v, shade] = corner[k];
      positions.push(q[0], q[1], q[2]);
      normals.push(normal[0], normal[1], normal[2]);
      uvs.push(u, v);
      colors.push(shade, shade, shade);
    }
  };
  const trunk = (top, radius, region) => {
    const sides = 5;
    for (let k = 0; k < sides; k++) {
      const a0 = (k / sides) * Math.PI * 2;
      const a1 = ((k + 1) / sides) * Math.PI * 2;
      const n = [Math.cos((a0 + a1) / 2), 0, Math.sin((a0 + a1) / 2)];
      card([Math.cos(a0) * radius, 0, Math.sin(a0) * radius], [Math.cos(a1) * radius, 0, Math.sin(a1) * radius],
        [Math.cos(a1) * radius * 0.5, top, Math.sin(a1) * radius * 0.5], [Math.cos(a0) * radius * 0.5, top, Math.sin(a0) * radius * 0.5],
        region, n);
    }
  };
  /** A branch from the trunk at height y, out to `reach`, at angle a, drooping, `wide` across. */
  const branch = (y, reach, angle, wide, region, droop) => {
    const cx = Math.cos(angle);
    const cz = Math.sin(angle);
    // Across the branch, level, and a little tilted up at the far side (so it has some body).
    const sx = -cz;
    const sz = cx;
    const tip = [cx * reach, y - reach * droop, cz * reach];
    const base = [cx * 0.01, y + 0.01, cz * 0.01];
    const w0 = wide * 0.35;
    const w1 = wide;
    const up = [cx * 0.35, 0.9, cz * 0.35];
    card([base[0] - sx * w0, base[1], base[2] - sz * w0], [tip[0] - sx * w1, tip[1] + 0.01, tip[2] - sz * w1],
      [tip[0] + sx * w1, tip[1] - 0.01, tip[2] + sz * w1], [base[0] + sx * w0, base[1], base[2] + sz * w0],
      [region[0], region[1], region[2], region[3]], up, 0.62);
  };
  if (kind === 'pine') {
    trunk(0.86, 0.022, ATLAS.bark);
    // The upper trunk orange, as a pine's.
    // As full as it looks far off (where its picture is of it turned round, see bakeFarTrees).
    const tufts = 20 + Math.floor(random() * 5);
    for (let k = 0; k < tufts; k++) {
      const y = 0.6 + random() * 0.36;
      const a = random() * Math.PI * 2;
      const d = 0.02 + random() * 0.09 * (1 - (y - 0.6) * 1.2);
      const r = 0.07 + random() * 0.04;
      const cx = Math.cos(a) * d;
      const cz = Math.sin(a) * d;
      // Each tuft two cards crossed.
      for (const turn of [0, Math.PI / 2]) {
        const sx = Math.cos(a + turn) * r;
        const sz = Math.sin(a + turn) * r;
        card([cx - sx, y - r * 0.6, cz - sz], [cx + sx, y - r * 0.6, cz + sz], [cx + sx, y + r * 0.6, cz + sz],
          [cx - sx, y + r * 0.6, cz - sz], ATLAS.pineTuft, [Math.cos(a) * 0.5, 0.8, Math.sin(a) * 0.5]);
      }
    }
  } else {
    trunk(0.95, 0.03, ATLAS.bark);
    // Full as it looks far off (where its picture is of it turned round, see bakeFarTrees): many whorls, five
    // branches in each.
    const tiers = 10 + (variant === 2 ? 1 : 0);
    const perTier = 5;
    let turn = random() * Math.PI * 2;
    for (let t = 0; t < tiers; t++) {
      const h = t / tiers;
      const y = 0.1 + h * 0.84;
      // Longest at the bottom, to nothing at the top; a variant a little fuller or slimmer.
      const reach = (0.27 - (variant === 1 ? 0.03 : 0)) * Math.pow(1 - h, 0.9) + 0.025;
      turn += 2.4;
      for (let k = 0; k < perTier; k++) {
        const a = turn + (k / perTier) * Math.PI * 2 + (random() - 0.5) * 0.5;
        const r = reach * (0.85 + random() * 0.3);
        branch(y + (random() - 0.5) * 0.03, r, a, r * 0.42, ATLAS.spruceBranch, 0.45 + random() * 0.2);
      }
    }
    // The top: a small tuft, two cards crossed.
    for (const a of [0, Math.PI / 2]) {
      const sx = Math.cos(a) * 0.04;
      const sz = Math.sin(a) * 0.04;
      const [u0, v0, u1, v1] = ATLAS.spruceBranch;
      card([-sx, 0.9, -sz], [sx, 0.9, sz], [sx, 1.02, sz], [-sx, 1.02, -sz], [u0, v0, u1, v1], [0, 1, 0]);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return keep(geometry);
}

function mergeGeometries(list) {
  let count = 0;
  for (const g of list) count += g.attributes.position.count;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  let offset = 0;
  for (const g of list) {
    positions.set(g.attributes.position.array, offset * 3);
    colors.set(g.attributes.color.array, offset * 3);
    offset += g.attributes.position.count;
  }
  const merged = new THREE.BufferGeometry();
  merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  merged.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  if (list.every((g) => g.attributes.normal)) {
    const normals = new Float32Array(count * 3);
    let at = 0;
    for (const g of list) { normals.set(g.attributes.normal.array, at * 3); at += g.attributes.position.count; }
    merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  }
  return merged;
}

/**
 * The trees: spaced as dense as the map's ground says (profile.spacing, meters between trees), never on trails,
 * lakes, open land or roads, in squares (CHUNK_METERS) so those out of sight are skipped.
 */
function forest(course, ground, cleared, heightAt, m, width, height, profile, keep, trailKinds, ground3d) {
  // Nothing stands on a trail: for each place, how far it is (in tenths of a meter, at most 25.5 m) out from where
  // one skis fast on the nearest trail (its width as drawn, the room the race gives beside it, a wide trail's
  // banks), and 0 on the trails of the map's own trail picture and on the groomed areas. A tree, stump or tuft
  // stands only where this is more than its own reach (a big spruce's lowest branches reach out some 3.5 m), so
  // nothing reaches in over a trail; the forest goes right up to the trails, and fills the land between them.
  const clearOf = new Uint8Array(width * height).fill(255);
  const t = course.trailTypes;
  for (let i = 0; i < t.length; i++) if (t[i]) clearOf[i] = 0;
  const reachMost = 4.5;
  course.graph.edges.forEach((edge, number) => {
    const kind = trailKinds[number];
    const zone = (kind === 'wide' ? WIDE_METERS / 2 + 1.2 : kind === 'scooter' ? SCOOTER_METERS / 2 : NARROW_METERS / 2)
      + TRAIL_ROOM_METERS + TREE_TRAIL_ROOM;
    const r = Math.ceil((zone + reachMost) / m);
    // Every half pixel along the trail (some pieces, such as a join over a gap, have points only at their ends).
    const along = [];
    edge.points.forEach((p, k) => {
      const q = edge.points[k + 1];
      along.push(p);
      if (!q) return;
      const steps = Math.floor(Math.hypot(q.x - p.x, q.y - p.y) / 0.5);
      for (let j = 1; j < steps; j++) along.push({ x: p.x + (q.x - p.x) * j / steps, y: p.y + (q.y - p.y) * j / steps });
    });
    for (const p of along) {
      for (let ny = Math.max(0, Math.floor(p.y) - r); ny <= Math.min(height - 1, Math.floor(p.y) + r); ny++) {
        for (let nx = Math.max(0, Math.floor(p.x) - r); nx <= Math.min(width - 1, Math.floor(p.x) + r); nx++) {
          const out = Math.hypot(nx + 0.5 - p.x, ny + 0.5 - p.y) * m - zone;
          const tenths = out <= 0 ? 0 : Math.min(255, Math.round(out * 10));
          const k = ny * width + nx;
          if (tenths < clearOf[k]) clearOf[k] = tenths;
        }
      }
    }
  });
  /** Whether a thing reaching `reach` meters out from its middle can stand at (x, y) (pixels). */
  const fits = (x, y, reach) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || iy < 0 || ix >= width || iy >= height) return false;
    return clearOf[iy * width + ix] > reach * 10;
  };
  const nearTrail = { at: (i) => clearOf[i] === 0 };
  // The controls, the start and the finish stay in the open.
  const marks = [course.layout.start, course.layout.finish, ...course.layout.controls];
  const clearAround = 4 / m;
  const kinds = Object.keys(profile.trees);
  const group = new THREE.Group();
  const material = keep(new THREE.MeshLambertMaterial({ vertexColors: true }));
  windInTrees(material);
  // The trees themselves: cards with the trees' picture, cut out where it is clear (alpha test: no sorting, no
  // blending, as cheap as solid), both sides seen.
  const treeMaterial = keep(new THREE.MeshLambertMaterial({ map: keep(treeAtlas()), vertexColors: true, alphaTest: 0.45,
    side: THREE.DoubleSide }));
  windInTrees(treeMaterial, 'near');
  // The simple trees: all of them in squares further off; in the near squares only those beyond the full ones.
  // Far off, a tree is a picture of the near one (bakeFarTrees), on two cards crossed: the same tree, as cheap
  // as can be. (A lower cut-out threshold than near: far off the picture's mipmaps make its edges see-through.)
  const farLook = { map: treeMaterial.map, vertexColors: true, alphaTest: 0.3, side: THREE.DoubleSide };
  const farMaterial = keep(new THREE.MeshLambertMaterial(farLook));
  windInTrees(farMaterial);
  const farBeyondMaterial = keep(new THREE.MeshLambertMaterial(farLook));
  windInTrees(farBeyondMaterial, 'far');
  const shapes = {};
  for (const k of new Set([...kinds, 'spruce', 'pine'])) {
    for (let v = 0; v < TREE_VARIANTS; v++) shapes[v ? `${k}~${v}` : k] = treeGeometry(k, keep, v);
  }
  shapes.tuft = tuftGeometry(keep);
  shapes.stump = stumpGeometry(keep);
  // Far off a tree is a simple cone (some 12 triangles instead of 90), and the small things are not drawn.
  const simple = {};
  for (const k of Object.keys(shapes)) if (k !== 'tuft' && k !== 'stump' && !k.includes('~')) simple[k] = farTreeGeometry(k, shapes[k], keep);
  /**
   * The far trees' pictures: each kind's near tree drawn once from the side (unlit: the far cards are lit as
   * they stand) into its place in the trees' picture (ATLAS.spruceFar, pineFar). Done when the world is made,
   * and again when the photographs have come (the picture is then painted anew).
   */
  group.userData.bakeFarTrees = (renderer) => {
    const atlas = treeMaterial.map;
    const canvas = atlas.image;
    const g = canvas.getContext('2d');
    const pixels = canvas.width / 2;
    const target = new THREE.WebGLRenderTarget(pixels, pixels);
    target.texture.colorSpace = THREE.SRGBColorSpace;
    const scene = new THREE.Scene();
    const look = new THREE.MeshBasicMaterial({ map: atlas, vertexColors: true, alphaTest: 0.45, side: THREE.DoubleSide });
    const data = new Uint8Array(pixels * pixels * 4);
    const before = renderer.getRenderTarget();
    const clear = renderer.getClearColor(new THREE.Color());
    const clearAlpha = renderer.getClearAlpha();
    for (const [kind, region] of [['spruce', ATLAS.spruceFar], ['pine', ATLAS.pineFar]]) {
      if (!shapes[kind] || !simple[kind]) continue;
      const box = simple[kind].userData.box;
      const mesh = new THREE.Mesh(shapes[kind], look);
      scene.add(mesh);
      // Seen a little from above, as the trees are seen (the branches' cards lie nearly flat: from the side
      // they would be thin lines).
      const half = box.width / 2;
      const camera = new THREE.OrthographicCamera(-half, half, box.top - box.middle, box.bottom - box.middle, -10, 10);
      camera.position.set(0, box.middle + Math.sin(FAR_PICTURE_PITCH) * 5, Math.cos(FAR_PICTURE_PITCH) * 5);
      camera.lookAt(0, box.middle, 0);
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x2a3a2c, 0);
      renderer.clear();
      // The tree turned a little, twice over in the one picture: from any one side some branches point at the
      // eye and show as thin lines; walked past, a tree shows its branches all round.
      const autoClear = renderer.autoClear;
      renderer.autoClear = false;
      for (let k = 0; k < 2; k++) {
        mesh.rotation.y = k * Math.PI / 6;
        renderer.render(scene, camera);
      }
      renderer.autoClear = autoClear;
      renderer.readRenderTargetPixels(target, 0, 0, pixels, pixels, data);
      scene.remove(mesh);
      // Upside down (the GPU's rows go up), into the picture's region.
      const picture = new ImageData(pixels, pixels);
      for (let y = 0; y < pixels; y++) picture.data.set(data.subarray((pixels - 1 - y) * pixels * 4, (pixels - y) * pixels * 4), y * pixels * 4);
      const [u0, , , v1] = region;
      g.clearRect(u0 * canvas.width, (1 - v1) * canvas.height, pixels, pixels);
      g.putImageData(picture, u0 * canvas.width, (1 - v1) * canvas.height);
    }
    renderer.setRenderTarget(before);
    renderer.setClearColor(clear, clearAlpha);
    target.dispose();
    look.dispose();
    atlas.needsUpdate = true;
  };
  // The trees' shadows on the snow, in the low sun (look.js): one strip for each tree, laid on the ground.
  const shadowGeometry = shadowStrip(keep);
  const shadowMaterials = {
    spruce: keep(treeShadowMaterial('spruce', ground3d, profile.sky)),
    pine: keep(treeShadowMaterial('pine', ground3d, profile.sky)),
  };
  const matrix = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const place = new THREE.Vector3();
  const scale = new THREE.Vector3();
  const trianglesOf = (mesh) => (mesh ? mesh.count * mesh.geometry.attributes.position.count / 3 : 0);
  // A fine grid of possible places (every 2 m); each is used with the chance its ground's density gives.
  const cell = 2 / m;
  const thin = Math.max(1, (width * height * m * m) / FULL_FOREST_AREA);

  /**
   * The trees of one square of the map (CHUNK_METERS each way), as instanced meshes, one for each kind of tree or
   * thing: the same each time it is made (its own random numbers, from where it is).
   */
  const makeSquare = (square) => {
    let seed = (square.cx * 73856093 ^ square.cy * 19349663 ^ 12345) >>> 0;
    seed = seed % 2147483646 + 1;
    const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const byKind = new Map();
    const add = (kind, entry) => { if (!byKind.has(kind)) byKind.set(kind, []); byKind.get(kind).push(entry); };
    const x0 = square.cx * CHUNK_METERS / m;
    const y0 = square.cy * CHUNK_METERS / m;
    const x1 = Math.min(width, x0 + CHUNK_METERS / m);
    const y1 = Math.min(height, y0 + CHUNK_METERS / m);
    for (let gy = y0; gy < y1; gy += cell) {
      for (let gx = x0; gx < x1; gx += cell) {
        const x = gx + random() * cell;
        const y = gy + random() * cell;
        const ix = Math.floor(x);
        const iy = Math.floor(y);
        if (ix >= width || iy >= height) continue;
        const i = iy * width + ix;
        if (clearOf[i] === 0 || cleared[i]) continue;
        if (marks.some((p) => Math.hypot(p.x - x, p.y - y) < clearAround)) continue;
        // The small things: young trees, stumps, tufts.
        const small = UNDERGROWTH[ground[i]];
        if (small) {
          for (const thing of Object.keys(small)) {
            if (random() > (2 * 2) / (small[thing] * small[thing] * thin)) continue;
            const sx = x + (random() - 0.5) * cell;
            const sy = y + (random() - 0.5) * cell;
            const ii = Math.floor(sy) * width + Math.floor(sx);
            let shape = thing;
            let size = 1;
            if (thing === 'young') {
              shape = random() < (profile.trees.spruce ?? 0.5) ? 'spruce' : 'pine';
              size = 0.8 + random() * 2.6;
            } else if (thing === 'tuft') {
              size = 0.25 + random() * 0.3;
            } else {
              size = 0.8 + random() * 0.5;
            }
            // Its own place: not on a trail, nor reaching in over one (a young tree's branches; a stump, a tuft).
            const reach = thing === 'young' ? size * crownShare(shape) : 0.4;
            if (!fits(sx, sy, reach) || cleared[ii]) continue;
            // Young trees in meshes of their own (shorter, set a little lower).
            if (thing === 'young') { const v = Math.floor(random() * TREE_VARIANTS); if (v) shape = `${shape}~${v}`; }
            add(thing === 'young' ? `young-${shape}` : shape, [sx * m, heightAt(sx, sy) - (thing === 'young' ? 0.15 : 0.05),
              sy * m, size, random() * Math.PI * 2]);
          }
        }
        const spacing = profile.spacing[ground[i]];
        if (!spacing) continue;
        if (random() > (2 * 2) / (spacing * spacing * thin)) continue;
        // The kind of tree: by the profile's shares.
        let pick = random();
        let kind = kinds[0];
        for (const k of kinds) { pick -= profile.trees[k]; if (pick <= 0) { kind = k; break; } }
        const size = profile.treeHeight[0] + random() * (profile.treeHeight[1] - profile.treeHeight[0]);
        if (!fits(x, y, size * crownShare(kind))) continue;
        const variant = Math.floor(random() * TREE_VARIANTS);
        if (variant) kind = `${kind}~${variant}`;
        add(kind, [x * m, heightAt(x, y) - 0.2, y * m, size, random() * Math.PI * 2]);
      }
    }
    square.parts = [];
    for (const [key, trees] of byKind) {
      const small = key === 'tuft' || key === 'stump';
      const name = key.startsWith('young-') ? key.slice(6) : key;
      const base = name.split('~')[0];
      // Where each stands: its matrix (16 numbers), and where it is (x, z) to find those near the eye.
      const matrices = new Float32Array(trees.length * 16);
      const spots = new Float32Array(trees.length * 2);
      trees.forEach(([x, y, z, size, turn], k) => {
        q.setFromAxisAngle(up, turn);
        const flat = small ? 1 : 0.9;
        matrix.compose(place.set(x, y, z), q, scale.set(size * flat, size, size * flat));
        matrix.toArray(matrices, k * 16);
        spots[k * 2] = x;
        spots[k * 2 + 1] = z;
      });
      // The stumps and tufts of the square, drawn only near by (SMALL_THINGS_METERS).
      if (small) {
        const near = new THREE.InstancedMesh(shapes[name], material, trees.length);
        near.instanceMatrix.array.set(matrices);
        near.computeBoundingSphere();
        near.visible = false;
        group.add(near);
        square.parts.push({ near, small, nearTriangles: trianglesOf(near) });
        continue;
      }
      // The trees, simple: all of them for a square further off, only those beyond the full ones for a near
      // square (the full ones near the eye are drawn by `close`, see below).
      const far = new THREE.InstancedMesh(simple[base], farMaterial, trees.length);
      far.instanceMatrix.array.set(matrices);
      far.computeBoundingSphere();
      far.renderOrder = -1;
      far.visible = false;
      group.add(far);
      const farBeyond = new THREE.InstancedMesh(simple[base], farBeyondMaterial, trees.length);
      farBeyond.instanceMatrix = far.instanceMatrix;
      farBeyond.boundingSphere = far.boundingSphere;
      farBeyond.renderOrder = -1;
      farBeyond.visible = false;
      group.add(farBeyond);
      square.parts.push({ far, farBeyond, small, farTriangles: trianglesOf(far), name, base,
        young: key.startsWith('young-'), matrices, spots });
    }
  };
  const dropSquare = (square) => {
    for (const part of square.parts) {
      if (part.near) { group.remove(part.near); part.near.dispose(); }
      if (part.far) { group.remove(part.far); group.remove(part.farBeyond); part.far.dispose(); }
    }
    square.parts = null;
    closeDirty = true;
  };

  /**
   * The trees near the eye in full (cards with branches, within TREE_DETAIL_METERS), and the grown trees'
   * shadows (within CLOSE_SHADOW_METERS): one instanced mesh for each shape, filled with only those trees, from
   * the squares made, again whenever the eye has moved CLOSE_REFILL_METERS. So the full trees (some 80
   * triangles each) and the shadows are drawn only where they are seen, not for every tree of a square.
   */
  const close = new Map();
  const closeMesh = (key, geometry, mat, count, shadowOf) => {
    let mesh = close.get(key);
    if (!mesh || mesh.instanceMatrix.count < count) {
      if (mesh) { group.remove(mesh); mesh.dispose(); }
      mesh = new THREE.InstancedMesh(geometry, mat, Math.max(64, Math.ceil(count * 1.5)));
      mesh.frustumCulled = false;
      mesh.renderOrder = shadowOf ? 1 : -1;
      close.set(key, mesh);
      group.add(mesh);
    }
    return mesh;
  };
  let closeAt = null;
  let closeDirty = true;
  let closeTriangles = 0;
  const fillClose = (eye, on) => {
    const treeReach = TREE_DETAIL_METERS + CLOSE_REFILL_METERS + 2;
    const shadowReach = CLOSE_SHADOW_METERS + CLOSE_REFILL_METERS + 2;
    const counts = new Map();
    const picked = [];
    for (const sq of squares) {
      if (!sq.parts || sq.distance > shadowReach) continue;
      for (const part of sq.parts) {
        if (part.small) continue;
        const { spots } = part;
        const n = spots.length / 2;
        const treeKey = part.name;
        const shadowKey = part.young ? null : `shadow-${part.base}`;
        for (let k = 0; k < n; k++) {
          const d = Math.hypot(spots[k * 2] - eye.x, spots[k * 2 + 1] - eye.z);
          if (d < treeReach) { picked.push(treeKey, part.matrices, k); counts.set(treeKey, (counts.get(treeKey) ?? 0) + 1); }
          if (shadowKey && d < shadowReach) { picked.push(shadowKey, part.matrices, k); counts.set(shadowKey, (counts.get(shadowKey) ?? 0) + 1); }
        }
      }
    }
    const filled = new Map();
    for (const [key, count] of counts) {
      const shadow = key.startsWith('shadow-');
      const base = shadow ? key.slice(7) : null;
      closeMesh(key, shadow ? shadowGeometry : shapes[key], shadow ? (shadowMaterials[base] ?? shadowMaterials.spruce)
        : treeMaterial, count, shadow);
      filled.set(key, 0);
    }
    for (let i = 0; i < picked.length; i += 3) {
      const key = picked[i];
      const mesh = close.get(key);
      const at = filled.get(key);
      mesh.instanceMatrix.array.set(picked[i + 1].subarray(picked[i + 2] * 16, picked[i + 2] * 16 + 16), at * 16);
      filled.set(key, at + 1);
    }
    closeTriangles = 0;
    for (const [key, mesh] of close) {
      const count = filled.get(key) ?? 0;
      mesh.count = count;
      mesh.visible = on && count > 0;
      if (count) {
        mesh.instanceMatrix.clearUpdateRanges();
        mesh.instanceMatrix.addUpdateRange(0, count * 16);
        mesh.instanceMatrix.needsUpdate = true;
      }
      if (!key.startsWith('shadow-')) closeTriangles += count * mesh.geometry.attributes.position.count / 3;
    }
    closeAt = { x: eye.x, z: eye.z };
    closeDirty = false;
  };

  // The squares of the map; each is made only when the eye comes within sight of it, and let go far behind.
  const squares = [];
  for (let cy = 0; cy * CHUNK_METERS < height * m; cy++) {
    for (let cx = 0; cx * CHUNK_METERS < width * m; cx++) {
      squares.push({ cx, cy, x: (cx + 0.5) * CHUNK_METERS, z: (cy + 0.5) * CHUNK_METERS, parts: null, distance: 0 });
    }
  }
  // How thick the forest is, in cells of SEE_CELL_METERS: the trees' crowns in the way for each meter one looks
  // through it (trees a square meter, as the ground's spacing says, times a crown's width).
  const seeCell = SEE_CELL_METERS / m;
  const seeColumns = Math.ceil(width / seeCell);
  const seeRows = Math.ceil(height / seeCell);
  const thickness = new Float32Array(seeColumns * seeRows);
  for (let cy = 0; cy < seeRows; cy++) {
    for (let cx = 0; cx < seeColumns; cx++) {
      let sum = 0;
      let count = 0;
      for (let y = cy * seeCell; y < Math.min(height, (cy + 1) * seeCell); y += 2 / m) {
        for (let x = cx * seeCell; x < Math.min(width, (cx + 1) * seeCell); x += 2 / m) {
          const i = Math.floor(y) * width + Math.floor(x);
          const spacing = profile.spacing[ground[i]];
          count++;
          if (spacing && !nearTrail.at(i) && !cleared[i]) sum += 1 / (spacing * spacing * thin);
        }
      }
      thickness[cy * seeColumns + cx] = count ? (sum / count) * CROWN_METERS : 0;
    }
  }
  /**
   * How much forest (crowns in the way, summed) one looks through from the eye to the trees at a place (meters
   * in the world): only where the line of sight goes lower than the treetops (from a hill one sees over the
   * forest below).
   */
  const forestBetween = (eye, x, z) => {
    const length = Math.hypot(x - eye.x, z - eye.z);
    const steps = Math.ceil(length / (SEE_CELL_METERS / 2));
    const aim = heightAt(x / m, z / m) + SEEN_AT_METERS;
    let depth = 0;
    for (let k = 1; k < steps; k++) {
      const f = k / steps;
      const px = eye.x + (x - eye.x) * f;
      const pz = eye.z + (z - eye.z) * f;
      const cx = Math.floor(px / SEE_CELL_METERS);
      const cy = Math.floor(pz / SEE_CELL_METERS);
      if (cx < 0 || cy < 0 || cx >= seeColumns || cy >= seeRows) continue;
      const sight = eye.y + (aim - eye.y) * f;
      if (sight > heightAt(px / m, pz / m) + TREETOP_METERS) continue;
      depth += thickness[cy * seeColumns + cx] * (length / steps);
    }
    return depth;
  };
  let lastEye = null;
  let lastSight = null;
  const lookDirection = new THREE.Vector3();
  const stats = { triangles: 0, budget: TREE_TRIANGLE_BUDGET, full: false, hidden: 0, squares: 0, behind: 0 };
  let lastLook = null;
  /**
   * Each frame: only what can be seen is made. A square of forest is made when it comes into sight (within
   * `reach`, where the fog hides all, in the view's width with a margin for turning, and not hidden behind
   * thick forest), the nearest first, as many as a few milliseconds a frame allow (all at once the first time);
   * one that has been out of sight a moment is let go again. The squares right round the eye are always kept,
   * so turning round shows forest at once. When the eye has moved or turned, what is drawn is chosen again: the
   * squares in sight, nearest first, in full near and simpler further off, as long as the triangles stay under
   * TREE_TRIANGLE_BUDGET. Returns how many triangles are drawn and whether the budget was reached.
   * `camera`: the eyes (their way and width of view); without it all round is in sight.
   */
  /** A grown tree in sight, 12 to 60 m from the eye, at random: { x, y, z, size } (world meters), or null. */
  group.userData.treeNear = (eye) => {
    const near = squares.filter((sq) => sq.parts && sq.seen && sq.distance < 60);
    if (!near.length) return null;
    const sq = near[Math.floor(Math.random() * near.length)];
    const parts = sq.parts.filter((c) => !c.small && !c.young && c.far.count);
    if (!parts.length) return null;
    const part = parts[Math.floor(Math.random() * parts.length)];
    for (let tries = 0; tries < 6; tries++) {
      part.far.getMatrixAt(Math.floor(Math.random() * part.far.count), matrix);
      matrix.decompose(place, q, scale);
      const d = Math.hypot(place.x - eye.x, place.z - eye.z);
      if (d > 12 && d < 60) return { x: place.x, y: place.y, z: place.z, size: scale.y };
    }
    return null;
  };
  group.userData.updateDetail = (eye, reach = 400, camera = null) => {
    const first = lastEye === null;
    let changed = false;
    const now = performance.now();
    // The way one looks, and half the view's width (radians).
    let lookX = 0;
    let lookZ = -1;
    let halfWidth = Math.PI;
    if (camera) {
      camera.getWorldDirection(lookDirection);
      const l = Math.hypot(lookDirection.x, lookDirection.z) || 1;
      lookX = lookDirection.x / l;
      lookZ = lookDirection.z / l;
      halfWidth = Math.atan(Math.tan((camera.fov * Math.PI) / 360) * camera.aspect);
    }
    /** Whether a square is in the view, `margin` radians wider on each side. */
    const inView = (sq, margin) => {
      if (sq.distance < KEEP_ROUND_METERS) return true;
      const ax = sq.x - eye.x;
      const az = sq.z - eye.z;
      const d = Math.hypot(ax, az);
      const across = Math.asin(Math.min(1, (CHUNK_METERS * 0.75) / d));
      const angle = Math.acos(Math.max(-1, Math.min(1, (ax * lookX + az * lookZ) / d)));
      return angle - across <= halfWidth + margin;
    };
    for (const sq of squares) {
      // How far the eye is from the square's nearest side.
      const dx = Math.max(0, Math.abs(eye.x - sq.x) - CHUNK_METERS / 2);
      const dz = Math.max(0, Math.abs(eye.z - sq.z) - CHUNK_METERS / 2);
      sq.distance = Math.hypot(dx, dz);
      const seen = sq.distance <= reach && inView(sq, 0.05);
      if (seen !== sq.seen) { sq.seen = seen; changed = true; }
      sq.soon = sq.distance <= reach && inView(sq, MAKE_MARGIN);
      if (sq.soon) sq.lastSoon = now;
      // Out of sight a moment (or out of reach): let go.
      if (sq.parts && (sq.distance > reach + CHUNK_METERS / 2 || now - (sq.lastSoon ?? 0) > LET_GO_MS)) {
        dropSquare(sq);
        changed = true;
      }
    }
    // Squares behind thick forest (looking at their nearest corner or side) are not seen: not made, not drawn.
    // Worked out again when the eye has moved some meters.
    if (!lastSight || Math.hypot(eye.x - lastSight.x, eye.z - lastSight.z) > 8) {
      lastSight = { x: eye.x, z: eye.z };
      for (const sq of squares) {
        if (sq.distance > reach || sq.distance < FULL_TREES_METERS) { sq.behind = false; continue; }
        const nx = Math.max(sq.x - CHUNK_METERS / 2, Math.min(sq.x + CHUNK_METERS / 2, eye.x));
        const nz = Math.max(sq.z - CHUNK_METERS / 2, Math.min(sq.z + CHUNK_METERS / 2, eye.z));
        const was = sq.behind;
        sq.behind = forestBetween(eye, nx, nz) > HIDDEN_DEPTH;
        if (was !== sq.behind) changed = true;
      }
    }
    // Those in sight first, then those just beside the view (for a turn), each nearest first.
    const wanted = squares.filter((sq) => !sq.parts && sq.soon && !sq.behind)
      .sort((p, r) => (p.seen === r.seen ? p.distance - r.distance : p.seen ? -1 : 1));
    for (const sq of wanted) {
      if (!first && performance.now() - now > MAKE_MS_A_FRAME) break;
      makeSquare(sq);
      changed = true;
      if (sq.distance < CLOSE_SHADOW_METERS + CLOSE_REFILL_METERS + 2) closeDirty = true;
    }
    if (closeDirty || !closeAt || Math.hypot(eye.x - closeAt.x, eye.z - closeAt.z) > CLOSE_REFILL_METERS) {
      fillClose(eye, true);
    }
    const turned = lastLook && lookX * lastLook.x + lookZ * lastLook.z < Math.cos(0.03);
    if (!changed && !turned && lastEye && Math.hypot(eye.x - lastEye.x, eye.z - lastEye.z) < 2) return stats;
    lastEye = { x: eye.x, z: eye.z };
    lastLook = { x: lookX, z: lookZ };
    const order = squares.filter((sq) => sq.parts).sort((p, r) => p.distance - r.distance);
    // The full trees near the eye first; then the squares, nearest first, while the budget lasts: when it is
    // reached, the squares from there out are left out (the furthest go, never a near one before a far one).
    let used = closeTriangles;
    let hidden = 0;
    let full = false;
    const show = (mesh, on) => { if (mesh) mesh.visible = on; };
    for (const sq of order) {
      const out = sq.distance > reach || sq.behind || !sq.seen;
      if (!out && !full) {
        let cost = 0;
        for (const c of sq.parts) cost += c.small ? (sq.distance < SMALL_THINGS_METERS ? c.nearTriangles : 0) : c.farTriangles;
        if (used + cost > TREE_TRIANGLE_BUDGET) full = true;
        else used += cost;
      }
      if (!out && full) hidden++;
      const on = !out && !full;
      const near = sq.distance < TREE_DETAIL_METERS;
      for (const c of sq.parts) {
        if (c.small) { show(c.near, on && sq.distance < SMALL_THINGS_METERS); continue; }
        show(c.farBeyond, on && near);
        show(c.far, on && !near);
      }
    }
    const behind = squares.filter((sq) => sq.behind).length;
    Object.assign(stats, { triangles: used, full, hidden, squares: order.length, behind, made: order.length });
    return stats;
  };
  return group;
}

/**
 * At most this many triangles of trees, young trees, stumps and tufts are drawn at once: the nearest first,
 * the furthest left out when there are more (see forest). The test site shows how near a map comes to it.
 */
const TREE_TRIANGLE_BUDGET = 100000;
/** How far the forest's thickness is known in cells of this size (m) … */
const SEE_CELL_METERS = 20;
/** … a tree's crown this wide (m) in the way … */
const CROWN_METERS = 2.5;
/** … and a square behind this much of it (crowns summed: some 97 % of the way hidden) is not seen … */
const HIDDEN_DEPTH = 3.5;
/** … where the line of sight (to its trees this high, m) goes below the treetops (this high, m) on the way. */
const SEEN_AT_METERS = 6;
const TREETOP_METERS = 12;
/** Each kind of tree comes in this many shapes (treeGeometry's variants). */
const TREE_VARIANTS = 3;
/** Trees' shadows are drawn this near (m; they fade out before it, see treeShadowMaterial in look.js) … */
const CLOSE_SHADOW_METERS = 85;
/** … and the full trees and shadows near the eye are chosen again when it has moved this far (m). */
const CLOSE_REFILL_METERS = 6;
/** Squares of forest are made while skiing for at most this many milliseconds a frame. */
const MAKE_MS_A_FRAME = 5;
/** A square is made when it comes within this much (radians) beside the view, so it is there as one turns … */
const MAKE_MARGIN = 0.45;
/** … and let go when it has been further out of sight than that for this long (ms). */
const LET_GO_MS = 1500;
/** The squares this near (m, to their nearest side) are always kept: one is in them or right by them. */
const KEEP_ROUND_METERS = 25;
/** Trees nearer than this (m, to their chunk's side) are drawn in full, further off simpler. */
const FULL_TREES_METERS = 40;
/** Young trees, stumps and tufts are drawn only this near (m). */
const SMALL_THINGS_METERS = 30;

/** How far from above the far trees' pictures are taken (radians). */
const FAR_PICTURE_PITCH = 0.3;

/**
 * A tree far off: two cards crossed, with the picture of the near tree on them (see bakeFarTrees), as wide and
 * high as the near tree (its box: near), four triangles. Lit as a cone would be (the normals out from the trunk
 * and up), so it is not lit as a flat card.
 */
function farTreeGeometry(kind, near, keep) {
  near.computeBoundingBox();
  const b = near.boundingBox;
  const width = Math.max(b.max.x - b.min.x, b.max.z - b.min.z, 0.05);
  // The picture is taken a little from above (FAR_PICTURE_PITCH): what it holds, from the tree's top to its
  // foot, is that much higher; the card as high, from the foot.
  const high = Math.max(b.max.y, 0.05);
  const middle = high / 2;
  const reach = middle * Math.cos(FAR_PICTURE_PITCH) + width / 2 * Math.sin(FAR_PICTURE_PITCH);
  const bottom = 0;
  const top = reach * 2;
  const [u0, v0, u1, v1] = kind === 'pine' ? ATLAS.pineFar : ATLAS.spruceFar;
  const positions = [];
  const normals = [];
  const uvs = [];
  for (const turn of [0, Math.PI / 2]) {
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    const corner = (across, up, u, v) => {
      positions.push(across * c, up, across * s);
      const n = new THREE.Vector3(Math.sign(across) * c, 0.6, Math.sign(across) * s).normalize();
      normals.push(n.x, n.y, n.z);
      uvs.push(u, v);
    };
    const h = width / 2;
    for (const [across, up, u, v] of [[-h, bottom, u0, v0], [h, bottom, u1, v0], [h, top, u1, v1],
      [-h, bottom, u0, v0], [h, top, u1, v1], [-h, top, u0, v1]]) corner(across, up, u, v);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Array(positions.length).fill(1), 3));
  geometry.userData.box = { width, top: middle + reach, bottom: middle - reach, middle };
  return keep(geometry);
}


/** A tuft of grass, sedge or heather through the snow, 1 m high: a few thin blades, straw yellow to brown. */
function tuftGeometry(keep) {
  const positions = [];
  const colors = [];
  for (let k = 0; k < 5; k++) {
    const a = k / 5 * Math.PI + 0.3;
    const lean = 0.25;
    const tx = Math.cos(a + 1.2) * lean;
    const tz = Math.sin(a + 1.2) * lean;
    const w = 0.09;
    positions.push(-Math.cos(a) * w, 0, -Math.sin(a) * w, Math.cos(a) * w, 0, Math.sin(a) * w, tx, 1 - k * 0.08, tz);
    const base = [0.45, 0.38, 0.24];
    const tip = k % 2 ? [0.78, 0.7, 0.46] : [0.66, 0.55, 0.36];
    colors.push(...base, ...base, ...tip);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  return keep(geometry);
}

/** A stump on a clear-cut, with snow on its top. */
function stumpGeometry(keep) {
  const side = new THREE.CylinderGeometry(0.2, 0.24, 0.4, 7, 1, true).toNonIndexed();
  side.translate(0, 0.2, 0);
  const top = new THREE.CircleGeometry(0.21, 7).toNonIndexed();
  top.rotateX(-Math.PI / 2);
  top.translate(0, 0.42, 0);
  const paint = (g, c) => {
    const n = g.attributes.position.count;
    const colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) colors.set(c, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    return g;
  };
  const merged = mergeGeometries([paint(side, [0.36, 0.27, 0.2]), paint(top, [0.93, 0.95, 0.97])]);
  merged.computeVertexNormals();
  return keep(merged);
}

/**
 * The houses: black on the map. A plain rectangle not too large is a house with a pitched, snowy roof, painted
 * as Swedish houses are (falu red, yellow, white); other shapes are larger buildings with flat roofs, built up
 * from their pixels.
 */
function houses(buildings, heightAt, m, width, keep) {
  const positions = [];
  const colors = [];
  let seed = 4242;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  const quad = (a, b, c, d, color) => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d);
    for (let k = 0; k < 6; k++) colors.push(...color);
  };
  const tri = (a, b, c, color) => {
    positions.push(...a, ...b, ...c);
    for (let k = 0; k < 3; k++) colors.push(...color);
  };
  const snow = [0.93, 0.95, 0.98];
  const windowColor = [0.16, 0.2, 0.26];
  const paints = [[0.55, 0.12, 0.1], [0.55, 0.12, 0.1], [0.86, 0.73, 0.42], [0.9, 0.9, 0.87], [0.62, 0.66, 0.68]];
  for (const b of buildings) {
    if (b.rect && b.rect.length * b.rect.width * m * m < 450) {
      const r = b.rect;
      const ux = Math.cos(r.along);
      const uy = Math.sin(r.along);
      const L = r.length * m / 2;
      const Wd = r.width * m / 2;
      const cx = r.x * m;
      const cz = r.y * m;
      // Corners in world meters, along (u) and across (v) the house.
      const at = (a, c) => [cx + ux * a - uy * c, cz + uy * a + ux * c];
      const corners = [at(-L, -Wd), at(L, -Wd), at(L, Wd), at(-L, Wd)];
      let low = Infinity;
      let high = -Infinity;
      for (const [x, z] of corners) { const h = heightAt(x / m, z / m); low = Math.min(low, h); high = Math.max(high, h); }
      const storeys = L * Wd * 4 > 140 && random() < 0.5 ? 2 : 1;
      const eaves = high + 2.6 * storeys + 0.4;
      const base = low - 0.5;
      const ridge = eaves + Math.min(Wd * 0.75, 3.5);
      const paint = paints[Math.floor(random() * paints.length)];
      const P = (x, z, y) => [x, y, z];
      for (let k = 0; k < 4; k++) {
        const [x1, z1] = corners[k];
        const [x2, z2] = corners[(k + 1) % 4];
        quad(P(x1, z1, base), P(x2, z2, base), P(x2, z2, eaves), P(x1, z1, eaves), paint);
        // Windows: dark, a little out from the wall, every few meters.
        const wall = Math.hypot(x2 - x1, z2 - z1);
        const nx = (z2 - z1) / wall * -0.04;
        const nz = -(x2 - x1) / wall * -0.04;
        const count = Math.floor(wall / 3.2);
        for (let s = 0; s < storeys; s++) {
          const y0 = high + 0.9 + s * 2.6;
          for (let w = 0; w < count; w++) {
            const f0 = (w + 0.5) / count - 0.4 / wall;
            const f1 = (w + 0.5) / count + 0.4 / wall;
            const p = (f, y) => P(x1 + (x2 - x1) * f + nx, z1 + (z2 - z1) * f + nz, y);
            quad(p(f0, y0), p(f1, y0), p(f1, y0 + 1.1), p(f0, y0 + 1.1), windowColor);
          }
        }
      }
      // The roof: two snowy slopes along the house, a little out over the walls, and the gables.
      const over = 0.4;
      const [e1, e2, e3, e4] = [at(-L - over, -Wd - over), at(L + over, -Wd - over), at(L + over, Wd + over), at(-L - over, Wd + over)];
      const [r1, r2] = [at(-L - over, 0), at(L + over, 0)];
      const drop = over * (ridge - eaves) / Wd;
      quad(P(e1[0], e1[1], eaves - drop), P(e2[0], e2[1], eaves - drop), P(r2[0], r2[1], ridge), P(r1[0], r1[1], ridge), snow);
      quad(P(e3[0], e3[1], eaves - drop), P(e4[0], e4[1], eaves - drop), P(r1[0], r1[1], ridge), P(r2[0], r2[1], ridge), snow);
      const [g1, g2] = [at(-L, 0), at(L, 0)];
      tri(P(corners[0][0], corners[0][1], eaves), P(corners[3][0], corners[3][1], eaves), P(g1[0], g1[1], ridge), paint);
      tri(P(corners[1][0], corners[1][1], eaves), P(corners[2][0], corners[2][1], eaves), P(g2[0], g2[1], ridge), paint);
    } else {
      // A larger building: its pixels raised, with a flat snowy roof.
      const set = new Set(b.pixels);
      let low = Infinity;
      for (const i of b.pixels) low = Math.min(low, heightAt(i % width, Math.floor(i / width)));
      const top = low + 7 + random() * 4;
      const paint = random() < 0.5 ? [0.72, 0.7, 0.66] : [0.6, 0.5, 0.42];
      const base = low - 0.5;
      for (const i of b.pixels) {
        const px = i % width;
        const py = (i - px) / width;
        const x0 = px * m;
        const z0 = py * m;
        const x1 = x0 + m;
        const z1 = z0 + m;
        quad([x0, top, z0], [x1, top, z0], [x1, top, z1], [x0, top, z1], snow);
        const side = (a, c) => {
          // Storeys of 3 m: wall, a row of windows, wall.
          const cuts = [base];
          for (let y = low; y < top - 1; y += 3) cuts.push(y + 1.1, y + 2.1);
          cuts.push(top);
          for (let k = 0; k + 1 < cuts.length; k++) {
            const y0 = cuts[k];
            const y1 = Math.min(top, cuts[k + 1]);
            if (y1 <= y0) continue;
            quad([a[0], y0, a[1]], [c[0], y0, c[1]], [c[0], y1, c[1]], [a[0], y1, a[1]], k % 2 === 1 ? windowColor : paint);
          }
        };
        if (!set.has(i - width)) side([x0, z0], [x1, z0]);
        if (!set.has(i + width)) side([x1, z1], [x0, z1]);
        if (px === 0 || !set.has(i - 1)) side([x0, z1], [x0, z0]);
        if (px === width - 1 || !set.has(i + 1)) side([x1, z0], [x1, z1]);
      }
    }
  }
  const group = new THREE.Group();
  if (positions.length === 0) return group;
  const geometry = keep(new THREE.BufferGeometry());
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  group.add(new THREE.Mesh(geometry, keep(new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide }))));
  return group;
}

/** The power lines: wooden poles with a cross-arm at the map's ticks, and three wires sagging between them. */
function powerLines(lines, heightAt, m, keep) {
  const group = new THREE.Group();
  if (lines.length === 0) return group;
  const poles = [];
  const wires = [];
  const POLE = 10;
  for (const line of lines) {
    const dx = line.x2 - line.x1;
    const dy = line.y2 - line.y1;
    const length = Math.hypot(dx, dy);
    const ax = -dy / length;
    const ay = dx / length;
    const tops = [];
    for (const t of line.pylons) {
      const x = line.x1 + dx * t;
      const y = line.y1 + dy * t;
      const g = heightAt(x, y);
      const pole = new THREE.CylinderGeometry(0.13, 0.17, POLE, 6).toNonIndexed();
      pole.translate(x * m, g + POLE / 2 - 0.3, y * m);
      const arm = new THREE.BoxGeometry(3.4, 0.16, 0.16).toNonIndexed();
      arm.rotateY(-Math.atan2(ay, ax));
      arm.translate(x * m, g + POLE - 0.8, y * m);
      poles.push(pole, arm);
      tops.push([-1.5, 0, 1.5].map((s) => [x * m + ax * s, g + POLE - 0.7, y * m + ay * s]));
    }
    for (let k = 1; k < tops.length; k++) {
      for (let w = 0; w < 3; w++) {
        const a = tops[k - 1][w];
        const b = tops[k][w];
        const sag = Math.hypot(b[0] - a[0], b[2] - a[2]) * 0.025;
        const steps = 10;
        for (let s = 0; s < steps; s++) {
          for (const f of [s / steps, (s + 1) / steps]) {
            wires.push(a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f - sag * 4 * f * (1 - f), a[2] + (b[2] - a[2]) * f);
          }
        }
      }
    }
  }
  const wood = [0.38, 0.3, 0.24];
  for (const p of poles) {
    const n = p.attributes.position.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set(wood, i * 3);
    p.setAttribute('color', new THREE.BufferAttribute(c, 3));
  }
  const merged = keep(mergeGeometries(poles));
  merged.computeVertexNormals();
  for (const p of poles) p.dispose();
  group.add(new THREE.Mesh(merged, keep(new THREE.MeshLambertMaterial({ vertexColors: true }))));
  const wireGeometry = keep(new THREE.BufferGeometry());
  wireGeometry.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
  group.add(new THREE.LineSegments(wireGeometry, keep(new THREE.LineBasicMaterial({ color: 0x2a2d33 }))));
  return group;
}

/** A control's number, black on white, for the plate by the punching unit. */
function numberTexture(text) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 88;
  const g = canvas.getContext('2d');
  g.fillStyle = '#fff';
  g.fillRect(0, 0, 128, 88);
  g.fillStyle = '#111';
  g.font = 'bold 64px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 64, 47);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** A text on a banner, as a texture. */
function bannerTexture(text, keep) {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 96;
  const g = canvas.getContext('2d');
  g.fillStyle = '#d4202a';
  g.fillRect(0, 0, 512, 96);
  g.fillStyle = '#fff';
  g.font = 'bold 64px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 256, 50);
  const texture = keep(new THREE.CanvasTexture(canvas));
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** The controls (the orange and white flag on a stand), and an arch at the start and the finish. */
function courseMarks(course, heightAt, m, keep) {
  const group = new THREE.Group();
  const { start, finish, controls } = course.layout;
  // The flag (IOF: three squares of 30 cm in a prism, each cut corner to corner, white above and orange below),
  // of woven cloth, with the control's code in black on the white (the courses have no codes of their own: 31,
  // 32, ... in the course's order, as the plate on the unit).
  const flagMaterialFor = (code) => {
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const g = canvas.getContext('2d');
    g.fillStyle = '#f7f7f4';
    g.fillRect(0, 0, size, size);
    g.fillStyle = '#ef6a1d';
    g.beginPath();
    g.moveTo(size, 0);
    g.lineTo(size, size);
    g.lineTo(0, size);
    g.closePath();
    g.fill();
    // The weave: fine threads across and down, a little darker and lighter.
    for (let k = 0; k < size; k += 2) {
      g.fillStyle = k % 4 ? 'rgba(0, 0, 0, 0.035)' : 'rgba(255, 255, 255, 0.05)';
      g.fillRect(0, k, size, 1);
      g.fillRect(k, 0, 1, size);
    }
    // The hem round the edge.
    g.strokeStyle = 'rgba(0, 0, 0, 0.12)';
    g.lineWidth = 4;
    g.strokeRect(2, 2, size - 4, size - 4);
    g.fillStyle = '#1a1a1a';
    g.font = `bold ${Math.round(size * 0.3)}px sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(String(code), size * 0.32, size * 0.3);
    const texture = keep(new THREE.CanvasTexture(canvas));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return keep(new THREE.MeshLambertMaterial({ map: texture, side: THREE.DoubleSide }));
  };
  const made = madeMaterials(keep);
  const poleMaterial = made.aluminium;
  // A ski-O control: the flag (a prism of three orange and white squares) hung on a stand beside the trail, the
  // punching unit (orange, with its red light) on a stake, and a plate with the control's number, as at a race.
  // Cloth: bellied out a little, its lower edge hanging in a curve.
  const flagGeometry = keep(new THREE.PlaneGeometry(0.3, 0.3, 6, 6));
  {
    const p = flagGeometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const u = p.getX(i) / 0.3 + 0.5;
      const v = p.getY(i) / 0.3 + 0.5;
      p.setZ(i, Math.sin(u * Math.PI) * 0.018 * (0.4 + 0.6 * (1 - v)));
      p.setY(i, p.getY(i) - Math.sin(u * Math.PI) * 0.01 * (1 - v));
    }
    flagGeometry.computeVertexNormals();
  }
  const poleGeometry = keep(new THREE.CylinderGeometry(0.02, 0.025, 1.6, 10));
  const armGeometry = keep(new THREE.CylinderGeometry(0.012, 0.012, 0.45, 8));
  // The punching unit: a rounded orange box, with the hole for the chip in black.
  const unitGeometry = keep(roundedBox(0.09, 0.13, 0.05, 0.012));
  const unitMaterial = made.orange;
  const holeGeometry = keep(new THREE.CylinderGeometry(0.016, 0.016, 0.012, 12));
  const capGeometry = keep(new THREE.SphereGeometry(0.03, 10, 6));
  const clampGeometry = keep(roundedBox(0.06, 0.05, 0.06, 0.01));
  const lightMaterial = keep(new THREE.MeshBasicMaterial({ color: 0xff2a2a }));
  const lightGeometry = keep(new THREE.SphereGeometry(0.012, 6, 4));
  const stakeGeometry = keep(new THREE.CylinderGeometry(0.018, 0.018, 1.1, 6));
  const plateGeometry = keep(new THREE.PlaneGeometry(0.16, 0.11));
  controls.forEach((p, index) => {
    const code = 31 + index;
    const flagMaterial = flagMaterialFor(code);
    const stand = new THREE.Group();
    const pole = new THREE.Mesh(poleGeometry, poleMaterial);
    pole.position.y = 0.8;
    const arm = new THREE.Mesh(armGeometry, poleMaterial);
    arm.rotation.z = Math.PI / 2;
    arm.position.set(0.2, 1.55, 0);
    // A cap on the pole, and the clamp that holds the arm.
    const cap = new THREE.Mesh(capGeometry, made.darkMetal);
    cap.position.y = 1.61;
    const clamp = new THREE.Mesh(clampGeometry, made.darkMetal);
    clamp.position.y = 1.55;
    stand.add(pole, arm, cap, clamp);
    for (let k = 0; k < 3; k++) {
      const flag = new THREE.Mesh(flagGeometry, flagMaterial);
      const angle = (k / 3) * Math.PI * 2;
      flag.position.set(0.38 + Math.sin(angle) * 0.087, 1.38, Math.cos(angle) * 0.087);
      flag.rotation.y = angle;
      stand.add(flag);
    }
    // The punching unit on its own stake, a step from the flag, with the number plate under it.
    const stake = new THREE.Mesh(stakeGeometry, poleMaterial);
    stake.position.set(-0.6, 0.55, 0);
    const unit = new THREE.Mesh(unitGeometry, unitMaterial);
    unit.position.set(-0.6, 1.15, 0);
    const light = new THREE.Mesh(lightGeometry, lightMaterial);
    light.position.set(-0.6, 1.2, 0.03);
    const plateMaterial = keep(new THREE.MeshLambertMaterial({ map: keep(numberTexture(String(code))),
      side: THREE.DoubleSide }));
    const plate = new THREE.Mesh(plateGeometry, plateMaterial);
    plate.position.set(-0.6, 0.98, 0.03);
    const hole = new THREE.Mesh(holeGeometry, made.plastic);
    hole.rotation.x = Math.PI / 2;
    hole.position.set(-0.6, 1.13, 0.026);
    const holder = new THREE.Mesh(clampGeometry, made.darkMetal);
    holder.position.set(-0.6, 1.05, -0.01);
    stand.add(stake, unit, light, plate, hole, holder);
    stand.position.set(p.x * m, heightAt(p.x, p.y), p.y * m);
    stand.rotation.y = index * 1.7;
    group.add(stand);
  });
  // Arches: two posts and a banner, across the way from the start to the first control (and into the finish).
  const arch = (p, toward, text) => {
    const a = new THREE.Group();
    // Posts of aluminium truss-like tube on wide feet, a bar along the banner's top and bottom.
    const post = keep(new THREE.CylinderGeometry(0.08, 0.09, 3.6, 12));
    const postMaterial = made.darkMetal;
    const foot = keep(roundedBox(0.6, 0.06, 0.6, 0.02));
    const bar = keep(new THREE.CylinderGeometry(0.035, 0.035, 6.1, 10));
    for (const side of [-1, 1]) {
      const pp = new THREE.Mesh(post, postMaterial);
      pp.position.set(side * 3, 1.8, 0);
      const ff = new THREE.Mesh(foot, made.darkMetal);
      ff.position.set(side * 3, 0.03, 0);
      a.add(pp, ff);
    }
    for (const y of [2.53, 3.67]) {
      const b = new THREE.Mesh(bar, made.aluminium);
      b.rotation.z = Math.PI / 2;
      b.position.set(0, y, 0);
      a.add(b);
    }
    // Two sides, each with the text the right way round.
    const bannerGeometry = keep(new THREE.PlaneGeometry(6, 1.1));
    const bannerMaterial = keep(new THREE.MeshBasicMaterial({ map: bannerTexture(text, keep) }));
    for (const turn of [0, Math.PI]) {
      const banner = new THREE.Mesh(bannerGeometry, bannerMaterial);
      banner.position.set(0, 3.1, 0);
      banner.rotation.y = turn;
      a.add(banner);
    }
    a.position.set(p.x * m, heightAt(p.x, p.y), p.y * m);
    if (toward) a.rotation.y = -Math.atan2(toward.x - p.x, p.y - toward.y);
    group.add(a);
  };
  arch(start, controls[0] ?? finish, 'START');
  arch(finish, controls[controls.length - 1] ?? start, 'MÅL');
  return group;
}

/** Under a bridge the trail goes down this far (m) … */
const BRIDGE_DEPTH = 3.3;
/** … all the way down this far (m) along it from the crossing, then up to the ground over this (m). */
const BRIDGE_FLAT_METERS = 7;
const BRIDGE_RAMP_METERS = 26;
/** The cutting's floor is this much (m) wider than the trail each side, its sides going up over this (m). */
const CUTTING_FLOOR_METERS = 1.6;
const CUTTING_SIDE_METERS = 4.5;
/** The half widths (m) of the trails, as drawn. */
const TRAIL_HALF = { wide: WIDE_METERS / 2, scooter: SCOOTER_METERS / 2, narrow: NARROW_METERS / 2 };

const smooth01 = (f) => {
  const t = Math.min(1, Math.max(0, f));
  return t * t * (3 - 2 * t);
};

/**
 * Digs the cuttings under the bridges into the ground's heights: down along the trails under each bridge, and
 * up again to the ground some 30 m off. Returns the heights as they were (bilinear, (x, y) in map pixels), for
 * the trail on top: it goes over at the ground's height.
 */
function digUnderBridges(heights, bridges, course, kinds, m) {
  const { columns, rows, step, grid } = heights;
  const before = Float32Array.from(grid);
  const atTop = (x, y) => {
    const gx = Math.min(Math.max(x / step, 0), columns - 1.001);
    const gy = Math.min(Math.max(y / step, 0), rows - 1.001);
    const c = Math.floor(gx);
    const r = Math.floor(gy);
    const tx = gx - c;
    const ty = gy - r;
    const h = (cc, rr) => before[rr * columns + cc];
    return (h(c, r) * (1 - tx) + h(c + 1, r) * tx) * (1 - ty) + (h(c, r + 1) * (1 - tx) + h(c + 1, r + 1) * tx) * ty;
  };
  if (bridges.length === 0) return atTop;
  const dig = new Float32Array(grid.length);
  for (const bridge of bridges) {
    for (const number of bridge.under) {
      const edge = course.graph.edge(number);
      const from = edge.from === bridge.node;
      const half = (TRAIL_HALF[kinds[number]] ?? NARROW_METERS / 2) + CUTTING_FLOOR_METERS;
      const reach = (half + CUTTING_SIDE_METERS) / m;
      const most = Math.min(edge.length, (BRIDGE_FLAT_METERS + BRIDGE_RAMP_METERS) / m);
      for (let d = 0; d <= most; d += 1 / m) {
        const p = edge.pointAt(from ? d : edge.length - d);
        const depth = BRIDGE_DEPTH * (1 - smooth01((d * m - BRIDGE_FLAT_METERS) / BRIDGE_RAMP_METERS));
        const c0 = Math.floor((p.x - reach) / step);
        const c1 = Math.ceil((p.x + reach) / step);
        const r0 = Math.floor((p.y - reach) / step);
        const r1 = Math.ceil((p.y + reach) / step);
        for (let r = Math.max(0, r0); r <= Math.min(rows - 1, r1); r++) {
          for (let c = Math.max(0, c0); c <= Math.min(columns - 1, c1); c++) {
            const off = Math.hypot(c * step - p.x, r * step - p.y) * m;
            const v = depth * (1 - smooth01((off - half) / CUTTING_SIDE_METERS));
            if (v > dig[r * columns + c]) dig[r * columns + c] = v;
          }
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) grid[i] -= dig[i];
  return atTop;
}

/**
 * The skier's ground (heightAt, (x, y) in map pixels), near a bridge on it or under it: chosen as the skier
 * comes near, by the way they are going (along the trail on top, or across it), and kept till they are past.
 * heading as the 3D view's (0 north, the map's y down).
 */
function skierGround(bridges, heightAt, atTop, m) {
  const reach = 12 / m;
  let at = null;
  let over = false;
  return (x, y, heading) => {
    let near = null;
    for (const b of bridges) if (Math.abs(b.x - x) < reach && Math.abs(b.y - y) < reach) { near = b; break; }
    if (!near) {
      // (A look ahead, without a heading, leaves the choice as it is.)
      if (heading != null) at = null;
      return heightAt(x, y);
    }
    if (at !== near && heading != null) {
      at = near;
      const way = Math.atan2(-Math.cos(heading), Math.sin(heading));
      let turn = Math.abs(way - near.angle) % Math.PI;
      turn = Math.min(turn, Math.PI - turn);
      over = turn < Math.PI / 4;
    }
    return at === near && over ? atTop(x, y) : heightAt(x, y);
  };
}

/**
 * The bridges: a deck over the cutting, with low concrete walls along its sides, their ends turned out (as the
 * map's brackets), and the abutments under its ends. One mesh for all, cut in squares.
 */
function bridgeModels(bridges, course, kinds, heightAt, atTop, m, keep) {
  const group = new THREE.Group();
  if (bridges.length === 0) return group;
  const parts = [];
  const CONCRETE = [0.5, 0.5, 0.49];
  const DARK = [0.34, 0.34, 0.34];
  const SNOW = [0.9, 0.93, 0.97];
  const basis = new THREE.Matrix4();
  const U = new THREE.Vector3();
  const V = new THREE.Vector3();
  const Y = new THREE.Vector3();
  // A box: its middle (meters), its long way (ux, uz) rising by rise over its length, its sizes.
  const box = (cx, cy, cz, ux, uz, rise, length, width, thick, color) => {
    const g = new THREE.BoxGeometry(length, thick, width).toNonIndexed();
    U.set(ux * length, rise, uz * length).normalize();
    V.set(-uz, 0, ux);
    Y.crossVectors(V, U);
    basis.makeBasis(U, Y, V).setPosition(cx, cy, cz);
    g.applyMatrix4(basis);
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set(color, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    parts.push(g);
  };
  for (const b of bridges) {
    const ux = Math.cos(b.angle);
    const uy = Math.sin(b.angle);
    const vx = -uy;
    const vy = ux;
    const overHalf = Math.max(...b.over.map((e) => TRAIL_HALF[kinds[e]] ?? NARROW_METERS / 2));
    const underHalf = Math.max(...b.under.map((e) => TRAIL_HALF[kinds[e]] ?? NARROW_METERS / 2)) + CUTTING_FLOOR_METERS;
    const deckHalf = overHalf + 0.9;
    const span = underHalf + 0.4;
    const top = (s, t = 0) => atTop(b.x + (ux * s + vx * t) / m, b.y + (uy * s + vy * t) / m);
    const place = (s, t) => [(b.x + (ux * s + vx * t) / m) * m, (b.y + (uy * s + vy * t) / m) * m];
    // The deck: from one abutment to the other, just under the trail on it.
    {
      const [cx, cz] = place(0, 0);
      const rise = top(span) - top(-span);
      box(cx, top(0) - 0.27, cz, ux, uy, rise, span * 2 + 0.6, deckHalf * 2, 0.5, CONCRETE);
    }
    // The abutments: from the cutting's floor up to under the trail, at each end.
    for (const end of [-1, 1]) {
      const s = end * (span + CUTTING_SIDE_METERS / 2);
      const [cx, cz] = place(s, 0);
      const floor = heightAt(...[b.x + ux * end * span / m, b.y + uy * end * span / m]) - 0.4;
      const roof = top(s) - 0.12;
      box(cx, (floor + roof) / 2, cz, ux, uy, 0, CUTTING_SIDE_METERS + 0.2, deckHalf * 2 + 0.6, Math.max(0.3, roof - floor), DARK);
    }
    // The walls along the deck's sides, their ends turned out: the map's brackets.
    const wallHalf = span + 2.2;
    for (const side of [-1, 1]) {
      const t = side * (deckHalf + 0.15);
      const [cx, cz] = place(0, t);
      const rise = top(wallHalf, t) - top(-wallHalf, t);
      box(cx, top(0, t) + 0.42, cz, ux, uy, rise, wallHalf * 2, 0.3, 0.95, CONCRETE);
      box(cx, top(0, t) + 0.93, cz, ux, uy, rise, wallHalf * 2 + 0.05, 0.38, 0.08, SNOW);
      for (const end of [-1, 1]) {
        // The turned-out end: 2 m out at 40 degrees.
        const turn = 0.7;
        const wx = ux * Math.cos(turn) * end + vx * Math.sin(turn) * side;
        const wy = uy * Math.cos(turn) * end + vy * Math.sin(turn) * side;
        const s = end * wallHalf + (wx * ux + wy * uy) * 0.9;
        const tt = t + (wx * vx + wy * vy) * 0.9;
        const [ex, ez] = place(s, tt);
        box(ex, top(s, tt) + 0.42, ez, wx, wy, 0, 2, 0.3, 0.95, CONCRETE);
        box(ex, top(s, tt) + 0.93, ez, wx, wy, 0, 2.05, 0.38, 0.08, SNOW);
      }
    }
  }
  const merged = keep(mergeGeometries(parts));
  for (const p of parts) p.dispose();
  group.add(new THREE.Mesh(merged, keep(new THREE.MeshLambertMaterial({ vertexColors: true }))));
  return group;
}

/**
 * The fences the map shows: a small one wooden posts some 1.2 m high with two rails, a high one (game fence)
 * posts of 2.2 m with wire netting (lines) between them. One mesh and one set of lines for all, cut in squares.
 */
/** A fence mesh and wire set with nothing to show, so that their programs are made with the rest. */
function fencePlaceholders(look, keep) {
  const mesh = keep(new THREE.BufferGeometry());
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
  mesh.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]), 3));
  mesh.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(9), 3));
  const wire = keep(new THREE.BufferGeometry());
  wire.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(6), 3));
  return [new THREE.Mesh(mesh, look.wood), new THREE.LineSegments(wire, look.wire)];
}

function fenceModels(fences, heightAt, m, keep, look) {
  const group = new THREE.Group();
  if (!fences || fences.length === 0) return group;
  const parts = [];
  const wires = [];
  const WOOD = [0.36, 0.28, 0.21];
  const GREY_WOOD = [0.47, 0.43, 0.38];
  const color = (g, rgb) => {
    const n = g.attributes.position.count;
    const c = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) c.set(rgb, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    parts.push(g);
  };
  for (const f of fences) {
    const dx = (f.x2 - f.x1) * m;
    const dz = (f.y2 - f.y1) * m;
    const length = Math.hypot(dx, dz);
    if (length < 1) continue;
    const ux = dx / length;
    const uz = dz / length;
    const high = !!f.high;
    const gap = high ? 3 : 2.5;
    const tall = high ? 2.2 : 1.2;
    const n = Math.max(1, Math.round(length / gap));
    const tops = [];
    for (let k = 0; k <= n; k++) {
      const x = f.x1 * m + dx * k / n;
      const z = f.y1 * m + dz * k / n;
      const g = heightAt(x / m, z / m);
      const post = new THREE.BoxGeometry(0.11, tall + 0.4, 0.11).toNonIndexed();
      post.rotateY(-Math.atan2(uz, ux) + (k % 2 ? 0.05 : -0.04));
      post.translate(x, g + tall / 2 - 0.2, z);
      color(post, WOOD);
      tops.push([x, g, z]);
    }
    for (let k = 1; k < tops.length; k++) {
      const a = tops[k - 1];
      const b = tops[k];
      const span = Math.hypot(b[0] - a[0], b[2] - a[2]);
      if (!high) {
        // Two rails, a little sloping, as an old wooden fence.
        for (const h of [0.55, 1.0]) {
          const rail = new THREE.BoxGeometry(span + 0.1, 0.08, 0.05).toNonIndexed();
          rail.rotateZ(Math.atan2(b[1] - a[1], span));
          rail.rotateY(-Math.atan2(uz, ux));
          rail.translate((a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + h, (a[2] + b[2]) / 2);
          color(rail, GREY_WOOD);
        }
      } else {
        // Wire netting: lines along, and some up and down.
        for (const h of [0.25, 0.7, 1.15, 1.6, 2.05]) wires.push(a[0], a[1] + h, a[2], b[0], b[1] + h, b[2]);
        for (let s = 1; s < 4; s++) {
          const x = a[0] + (b[0] - a[0]) * s / 4;
          const z = a[2] + (b[2] - a[2]) * s / 4;
          const y = a[1] + (b[1] - a[1]) * s / 4;
          wires.push(x, y + 0.25, z, x, y + 2.05, z);
        }
      }
    }
  }
  if (parts.length) {
    const merged = keep(mergeGeometries(parts));
    for (const p of parts) p.dispose();
    group.add(new THREE.Mesh(merged, look.wood));
  }
  if (wires.length) {
    const lines = keep(new THREE.BufferGeometry());
    lines.setAttribute('position', new THREE.Float32BufferAttribute(wires, 3));
    group.add(new THREE.LineSegments(lines, look.wire));
  }
  return group;
}
