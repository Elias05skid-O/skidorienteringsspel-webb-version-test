// What the map's black print shows, for the 3D world (ISOM / ISSkiOM): buildings (black areas, often on the olive
// green of private land or the brown of paved areas), roads drawn as thick black lines, and power lines (a black
// line with short ticks across it at the pylons). Thin black lines without ticks (north lines, fences, the edges
// of roads) are left to the ground round them. No three.js here: only the map's pixels.

/** A pixel is black print: dark and grey (not the dark blue of a logo or the dark brown of a contour). */
export function isBlack(r, g, b) {
  return Math.max(r, g, b) < 95 && Math.max(r, g, b) - Math.min(r, g, b) < 40;
}

/** A building is at least this thick on the map (pixels): thinner black is a line. */
const BUILDING_CORE = 3;
/** A straight black line at least this long (m) may be a road or a power line. */
const LINE_MIN_METERS = 70;
/** Gaps (m) in a straight line that still count as the same line (a road under a trail, a tick missing). */
const LINE_GAP_METERS = 5;
/** A black line at least this thick (m) and with no ticks is a road. */
const ROAD_METERS = 4.8;
/** Ticks are looked for this far (pixels) to the sides of a line. */
const TICK_FROM = 2;
const TICK_TO = 5;
/** Pylons stand at least this far apart (m) and at most this far. */
const PYLON_SPACING = [18, 140];

/**
 * The map's black print sorted: returns { buildings: [{ pixels (indices), rect }], roads: [{ x1, y1, x2, y2, half }],
 * powerLines: [{ x1, y1, x2, y2, pylons: [t, …] (0 to 1 along) }], building (a mask of the buildings' pixels) }.
 * rect, when the building is close to a rectangle: { x, y, angle, length, width } in pixels.
 */
export function readBlackPrint(rgba, width, height, metersPerPixel) {
  const n = width * height;
  const black = new Uint8Array(n);
  for (let i = 0; i < n; i++) black[i] = isBlack(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]) ? 1 : 0;
  const white = (i) => rgba[i * 4] > 225 && rgba[i * 4 + 1] > 225 && rgba[i * 4 + 2] > 225;

  // How far each black pixel is from the nearest other pixel (Chebyshev), to know thick black from lines.
  const depth = new Uint8Array(n);
  for (let i = 0; i < n; i++) depth[i] = black[i] ? 255 : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!depth[i]) continue;
      let d = 255;
      if (x === 0 || y === 0) d = 1;
      else d = Math.min(d, depth[i - 1] + 1, depth[i - width] + 1, depth[i - width - 1] + 1,
        x < width - 1 ? depth[i - width + 1] + 1 : 1);
      depth[i] = Math.min(depth[i], d);
    }
  }
  for (let y = height - 1; y >= 0; y--) {
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      if (!depth[i]) continue;
      let d = 255;
      if (x === width - 1 || y === height - 1) d = 1;
      else d = Math.min(d, depth[i + 1] + 1, depth[i + width] + 1, depth[i + width + 1] + 1,
        x > 0 ? depth[i + width - 1] + 1 : 1);
      depth[i] = Math.min(depth[i], d);
    }
  }

  // Buildings: pieces of thick black, grown back out to their edges.
  const owner = new Int32Array(n).fill(-1);
  const pieces = [];
  const stack = [];
  for (let s = 0; s < n; s++) {
    if (depth[s] < BUILDING_CORE || owner[s] !== -1) continue;
    const id = pieces.length;
    const core = [];
    owner[s] = id;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop();
      core.push(i);
      const x = i % width;
      for (const k of [i - 1, i + 1, i - width, i + width, i - width - 1, i - width + 1, i + width - 1, i + width + 1]) {
        if (k < 0 || k >= n || Math.abs((k % width) - x) > 1) continue;
        if (depth[k] >= BUILDING_CORE && owner[k] === -1) { owner[k] = id; stack.push(k); }
      }
    }
    pieces.push(core);
  }
  // Grow each core out over the black round it (as far as the core was eroded).
  let front = [];
  for (const core of pieces) for (const i of core) front.push(i);
  for (let step = 0; step < BUILDING_CORE; step++) {
    const next = [];
    for (const i of front) {
      const x = i % width;
      for (const k of [i - 1, i + 1, i - width, i + width, i - width - 1, i - width + 1, i + width - 1, i + width + 1]) {
        if (k < 0 || k >= n || Math.abs((k % width) - x) > 1) continue;
        if (black[k] && owner[k] === -1) { owner[k] = owner[i]; next.push(k); }
      }
    }
    front = next;
  }
  const members = pieces.map(() => []);
  for (let i = 0; i < n; i++) if (owner[i] >= 0) members[owner[i]].push(i);

  const buildings = [];
  const building = new Uint8Array(n);
  // Thick black lines that are not houses: roads (a solid black line on the map is a road, straight or not).
  const road = new Uint8Array(n);
  const m2 = metersPerPixel * metersPerPixel;
  for (const pixels of members) {
    const area = pixels.length * m2;
    if (area < 30 || area > 40000) continue;
    const rect = rectangleOf(pixels, width);
    const fill = pixels.length / (rect.length * rect.width);
    const long = rect.length / rect.width;
    // Out on the white paper (the map's margin, a title or a logo), only small, plain rectangles are houses.
    let ring = 0;
    let ringWhite = 0;
    let touching = 0;
    let foreign = 0;
    for (const i of pixels) {
      for (const k of [i - 4, i + 4, i - 4 * width, i + 4 * width]) {
        if (k < 0 || k >= n || owner[k] >= 0) continue;
        ring++;
        if (white(k)) ringWhite++;
        // Dark blue or red round it: a logo or a sponsor's sign in the margin, not the map.
        const [r, g, b] = [rgba[k * 4], rgba[k * 4 + 1], rgba[k * 4 + 2]];
        if ((b > r + 30 && b < 160 && g < 120) || (r > 150 && g < 60 && b < 60)) foreign++;
      }
      for (const k of [i - 1, i + 1, i - width, i + width]) if (k >= 0 && k < n && black[k] && owner[k] !== owner[i]) touching++;
    }
    const onPaper = ring > 0 && ringWhite / ring > 0.8;
    if (foreign > ring * 0.1) continue;
    if (onPaper && (fill < 0.8 || long > 2.5 || area > 300)) continue;
    // A thick line, straight or winding: a road, not a house. It is long for how thick it is (its deepest pixel
    // is half its width), and not wide.
    let deepest = 0;
    for (const i of pixels) deepest = Math.max(deepest, depth[i]);
    const thick = 2 * deepest;
    if ((long > 6 && fill > 0.6) || (thick * metersPerPixel < 14 && pixels.length / (thick * thick) > 6)) {
      if (!onPaper) for (const i of pixels) road[i] = 1;
      continue;
    }
    // A small piece with a black line going on from it: a tick on a line (a railway, a power line), not a house.
    if (area < 150 && touching >= 2) continue;
    let top = height; let bottom = 0; let left = width; let right = 0;
    for (const i of pixels) {
      const x = i % width; const y = (i - x) / width;
      top = Math.min(top, y); bottom = Math.max(bottom, y); left = Math.min(left, x); right = Math.max(right, x);
    }
    buildings.push({ pixels, rect: fill > 0.8 && long < 4 ? rect : null, box: [left, top, right, bottom],
      thin: thick * metersPerPixel < 9 });
  }
  // Text (a title, a name on the map): letters in a row on the same line at the bottom, close together and about
  // as high. Houses (turned this way and that, of all sizes) are not as even.
  const text = new Set();
  for (const a of buildings) {
    const [l, t, r, b] = a.box;
    const h = b - t + 1;
    if (h < 12) continue;
    const row = buildings.filter((o) => {
      if (o === a || Math.abs(o.box[3] - b) > 2) return false;
      const oh = o.box[3] - o.box[1] + 1;
      return oh > h * 0.5 && oh < h * 2 && Math.max(o.box[0] - r, l - o.box[2]) < Math.max(h, oh) * 4;
    });
    if (row.length >= 2) { text.add(a); for (const o of row) text.add(o); }
  }
  for (let k = buildings.length - 1; k >= 0; k--) if (text.has(buildings[k])) buildings.splice(k, 1);
  for (const b of buildings) for (const i of b.pixels) building[i] = 1;
  // The other thick black lines are roads too (thin ones are fences, north lines and the like): what is at
  // least 3 pixels thick, grown out to the line's edges.
  let edge = [];
  const seen = new Uint8Array(n);
  for (let s = 0; s < n; s++) {
    if (depth[s] < 2 || building[s] || road[s] || seen[s]) continue;
    // A piece of such thick black: a road only if long (a small black square is a small house or a sign).
    const part = [];
    let x0 = width; let x1 = 0; let y0 = height; let y1 = 0;
    seen[s] = 1;
    stack.push(s);
    while (stack.length) {
      const i = stack.pop();
      part.push(i);
      const x = i % width; const y = (i - x) / width;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      for (const k of [i - 1, i + 1, i - width, i + width]) {
        if (k < 0 || k >= n || Math.abs((k % width) - x) > 1) continue;
        if (depth[k] >= 2 && !building[k] && !seen[k]) { seen[k] = 1; stack.push(k); }
      }
    }
    if (Math.hypot(x1 - x0, y1 - y0) * metersPerPixel < 25) continue;
    for (const i of part) if (!road[i]) { road[i] = 1; edge.push(i); }
  }
  for (let step = 0; step < 2; step++) {
    const next = [];
    for (const i of edge) {
      const x = i % width;
      for (const k of [i - 1, i + 1, i - width, i + width]) {
        if (k < 0 || k >= n || Math.abs((k % width) - x) > 1) continue;
        if (black[k] && !road[k] && !building[k]) { road[k] = 1; next.push(k); }
      }
    }
    edge = next;
  }
  // A short piece of road between two crossings looks like a small house: thin, and joined to roads (a house is
  // not drawn joined to one).
  for (let round = 0; round < 4; round++) {
    let changed = false;
    for (let k = buildings.length - 1; k >= 0; k--) {
      const b = buildings[k];
      if (!b.thin) continue;
      let contact = 0;
      for (const i of b.pixels) {
        for (const j of [i - 1, i + 1, i - width, i + width]) if (j >= 0 && j < n && road[j]) { contact++; break; }
      }
      if (contact < 2) continue;
      for (const i of b.pixels) { road[i] = 1; building[i] = 0; }
      buildings.splice(k, 1);
      changed = true;
    }
    if (!changed) break;
  }

  const { roads, powerLines: lines, fences, moreFences } = straightLines(black, building, width, height, metersPerPixel, rgba);
  // Not through a built-up area (the olive green of settlements, with its rows of houses).
  const powerLines = lines.filter((line) => settledShare(rgba, width, height, line) < 0.2);
  return { buildings, roads, powerLines, fences, moreFences, building, road };
}

/** The olive green of a built-up area (settlement) on the map. */
function isSettlement(r, g, b) {
  return r > 120 && r < 210 && g > 120 && g < 210 && b < 110 && Math.abs(r - g) < 40;
}

/** The share of a line's way that goes through a built-up area. */
function settledShare(rgba, width, height, line) {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  let hits = 0;
  let count = 0;
  for (let t = 0; t <= length; t += 2) {
    let settled = false;
    for (const s of [-4, -2, 2, 4]) {
      const ix = Math.round(line.x1 + (line.x2 - line.x1) * t / length - (line.y2 - line.y1) / length * s);
      const iy = Math.round(line.y1 + (line.y2 - line.y1) * t / length + (line.x2 - line.x1) / length * s);
      if (ix < 0 || iy < 0 || ix >= width || iy >= height) continue;
      const k = (iy * width + ix) * 4;
      if (isSettlement(rgba[k], rgba[k + 1], rgba[k + 2])) settled = true;
    }
    count++;
    if (settled) hits++;
  }
  return count ? hits / count : 0;
}

/** The rectangle round a piece of pixels, turned along its longest way. */
function rectangleOf(pixels, width) {
  let sx = 0;
  let sy = 0;
  for (const i of pixels) { sx += i % width; sy += Math.floor(i / width); }
  const cx = sx / pixels.length;
  const cy = sy / pixels.length;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const i of pixels) {
    const dx = (i % width) - cx;
    const dy = Math.floor(i / width) - cy;
    xx += dx * dx; yy += dy * dy; xy += dx * dy;
  }
  const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
  const ux = Math.cos(angle);
  const uy = Math.sin(angle);
  let a0 = Infinity; let a1 = -Infinity; let b0 = Infinity; let b1 = -Infinity;
  for (const i of pixels) {
    const dx = (i % width) - cx;
    const dy = Math.floor(i / width) - cy;
    const a = dx * ux + dy * uy;
    const b = -dx * uy + dy * ux;
    a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b);
  }
  const length = a1 - a0 + 1;
  const wide = b1 - b0 + 1;
  const ma = (a0 + a1) / 2;
  const mb = (b0 + b1) / 2;
  return { x: cx + ux * ma - uy * mb, y: cy + uy * ma + ux * mb, angle, length: Math.max(length, wide),
    width: Math.min(length, wide), along: length >= wide ? angle : angle + Math.PI / 2 };
}

/**
 * The long straight black lines (a Hough transform), each sorted by its look: thick with no ticks a road, with
 * ticks at even spacing a power line, others (north lines, fences) nothing.
 */
function straightLines(black, building, width, height, m, rgba) {
  const points = [];
  for (let i = 0; i < black.length; i++) if (black[i] && !building[i]) points.push(i);
  const roads = [];
  const powerLines = [];
  const fences = [];
  // Thin long lines that are neither: three or more side by side are a power line's wires (see wireBundles).
  const thin = [];
  if (points.length === 0) return { roads, powerLines, fences };
  const angles = 180;
  const diag = Math.ceil(Math.hypot(width, height));
  const rhos = diag * 2 + 1;
  const cos = new Float32Array(angles);
  const sin = new Float32Array(angles);
  for (let a = 0; a < angles; a++) { cos[a] = Math.cos(a * Math.PI / angles); sin[a] = Math.sin(a * Math.PI / angles); }
  const votes = new Int32Array(angles * rhos);
  const vote = (i, add) => {
    const x = i % width;
    const y = (i - x) / width;
    for (let a = 0; a < angles; a++) votes[a * rhos + Math.round(x * cos[a] + y * sin[a]) + diag] += add;
  };
  for (const i of points) vote(i, 1);
  const used = new Uint8Array(black.length);
  const minPixels = LINE_MIN_METERS / m;
  const fenceMin = FENCE_MIN_METERS / m;
  // A line must have this many pixels to be looked at (fewer: too short for four of a fence's ticks).
  const leastVotes = Math.max(fenceMin, FENCE_LEAST_PIXELS);
  const gap = LINE_GAP_METERS / m;
  const blackAt = (x, y) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    return ix >= 0 && iy >= 0 && ix < width && iy < height && black[iy * width + ix] && !building[iy * width + ix];
  };
  // The strongest line each round: from a heap of the candidates (the votes go down as lines are taken out, so
  // one taken off the heap with fewer votes than it had is put back with those), not a look through them all.
  const heap = [];
  const push = (k, v) => {
    heap.push([v, k]);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p][0] >= heap[i][0]) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let b = i;
        if (l < heap.length && heap[l][0] > heap[b][0]) b = l;
        if (r < heap.length && heap[r][0] > heap[b][0]) b = r;
        if (b === i) break;
        [heap[b], heap[i]] = [heap[i], heap[b]];
        i = b;
      }
    }
    return top;
  };
  for (let k = 0; k < votes.length; k++) if (votes[k] >= leastVotes) push(k, votes[k]);
  // One round: the strongest line left, taken out and looked at; false when there are none left.
  const step = (round) => {
    // After the long lines, only fences: the weaker lines left are no roads or power lines.
    const onlyFences = round >= LINE_ROUNDS;
    let best = -1;
    while (heap.length) {
      const [v, k] = pop();
      if (votes[k] === v) { best = k; break; }
      if (votes[k] >= leastVotes) push(k, votes[k]);
    }
    if (best < 0 || votes[best] < leastVotes) return false;
    const a = Math.floor(best / rhos);
    const rho = (best % rhos) - diag;
    // Along the line: the direction (dx, dy) and the side (nx, ny).
    const nx = cos[a];
    const ny = sin[a];
    const dx = -ny;
    const dy = nx;
    const ox = nx * rho;
    const oy = ny * rho;
    // The pieces of the line on the map, with gaps no longer than `gap`.
    // (Only where the line is on the map: t from tLow to tHigh.)
    let tLow = -diag;
    let tHigh = diag;
    for (const [o, d, size] of [[ox, dx, width], [oy, dy, height]]) {
      if (Math.abs(d) < 1e-9) continue;
      const ta = (-3 - o) / d;
      const tb = (size + 2 - o) / d;
      tLow = Math.max(tLow, Math.floor(Math.min(ta, tb)));
      tHigh = Math.min(tHigh, Math.ceil(Math.max(ta, tb)));
    }
    const runs = [];
    let start = null;
    let last = null;
    for (let t = tLow; t <= tHigh; t++) {
      const x = ox + dx * t;
      const y = oy + dy * t;
      if (x < -1 || y < -1 || x > width || y > height) continue;
      const on = blackAt(x, y) || blackAt(x + nx, y + ny) || blackAt(x - nx, y - ny);
      if (on) {
        if (start === null || t - last > gap) {
          if (start !== null) runs.push([start, last]);
          start = t;
        }
        last = t;
      }
    }
    if (start !== null) runs.push([start, last]);
    // Take the line's pixels out of the vote, whatever it turns out to be.
    for (let t = tLow; t <= tHigh; t++) {
      for (let s = -2; s <= 2; s++) {
        const ix = Math.round(ox + dx * t + nx * s);
        const iy = Math.round(oy + dy * t + ny * s);
        if (ix < 0 || iy < 0 || ix >= width || iy >= height) continue;
        const i = iy * width + ix;
        if (black[i] && !building[i] && !used[i]) { used[i] = 1; vote(i, -1); }
      }
    }
    votes[best] = 0;
    for (const [t0, t1] of runs) {
      if (t1 - t0 < fenceMin) continue;
      if (onlyFences && (t1 - t0) * m > FENCE_MAX_METERS) continue;
      // Thickness: the black across the line, on average.
      let across = 0;
      let samples = 0;
      let broad = 0;
      const hits = [];
      const sideHits = [[], []];
      for (let t = t0; t <= t1; t++) {
        const x = ox + dx * t;
        const y = oy + dy * t;
        const sideTicks = (side) => {
          let k = 0;
          for (let s = TICK_FROM; s <= TICK_TO; s++) if (blackAt(x + nx * s * side, y + ny * s * side)) k++;
          return k >= TICK_TO - TICK_FROM;
        };
        const sideNear = (side) => {
          for (let s = TICK_FROM; s <= TICK_FROM + 2; s++) if (blackAt(x + nx * s * side, y + ny * s * side)) return true;
          return false;
        };
        // A fence's tick: black a little out to the side that ends there (not another line going on out).
        const sideOut = (side) => {
          let k = 0;
          for (let s = FENCE_TICK_FROM; s <= FENCE_TICK_TO; s++) if (blackAt(x + nx * s * side, y + ny * s * side)) k++;
          if (k < 1) return false;
          for (let s = FENCE_TICK_TO + 2; s <= FENCE_TICK_TO + 5; s++) if (blackAt(x + nx * s * side, y + ny * s * side)) return false;
          return true;
        };
        if (!(blackAt(x, y) || blackAt(x + nx, y + ny) || blackAt(x - nx, y - ny))) {
          hits.push(0);
          sideHits[0].push(0);
          sideHits[1].push(0);
          continue;
        }
        let w = 0;
        for (let s = -6; s <= 6; s++) if (blackAt(x + nx * s, y + ny * s)) w++;
        if (w <= 8) { across += w; samples++; } else broad++;
        // A tick: black out to the side, past where the line itself is.
        let tick = 0;
        for (const side of [1, -1]) {
          let k = 0;
          for (let s = TICK_FROM; s <= TICK_TO; s++) if (blackAt(x + nx * s * side, y + ny * s * side)) k++;
          if (k >= TICK_TO - TICK_FROM) tick = 1;
        }
        // A power line's tick goes across the line, out on both sides; a fence's only out on one side, often
        // slanting (a few pixels further out, on either side, then).
        const tickBoth = tick && (sideTicks(1) ? sideNear(-1) : sideNear(1));
        hits.push(tickBoth ? 1 : 0);
        sideHits[0].push(sideOut(1) ? 1 : 0);
        sideHits[1].push(sideOut(-1) ? 1 : 0);
      }
      const thick = samples ? across / samples : 0;
      // Ticks: short runs of hits, at even spacing.
      const ticks = [];
      for (let k = 0; k < hits.length; k++) {
        if (!hits[k]) continue;
        let e = k;
        while (e + 1 < hits.length && hits[e + 1]) e++;
        if (e - k <= 3) ticks.push(t0 + (k + e) / 2);
        k = e;
      }
      const line = { x1: ox + dx * t0, y1: oy + dy * t0, x2: ox + dx * t1, y2: oy + dy * t1 };
      const long = t1 - t0 >= minPixels;
      const pylons = long ? evenTicks(ticks, m) : null;
      // Ticks out on one side only: a fence.
      // (A line across the whole map, as a north line, is no fence, whatever crosses it.)
      // (Nor a lake's shore: water along one side.)
      const fence = pylons || (t1 - t0) * m > FENCE_MAX_METERS || waterBeside(rgba, width, height, line)
        || gardenBeside(rgba, width, height, line) ? null : fenceOf(sideHits, t0, m);
      if (fence) {
        fences.push({ ...line, ...fence });
      } else if (!long || onlyFences) {
        // Too short for a road or a power line.
      } else if (pylons && thick * m < RAILWAY_METERS) {
        powerLines.push({ ...line, pylons: pylons.map((t) => (t - t0) / (t1 - t0)) });
      } else if (thick * m >= ROAD_METERS && broad < samples * 0.3) {
        roads.push({ ...line, half: thick / 2 + 0.5 });
      } else if (thick <= 3.5) {
        thin.push({ ...line, angle: a, rho, ticks: ticks.map((t) => ({ x: ox + dx * t, y: oy + dy * t })) });
      }
    }
    return true;
  };
  let round = 0;
  while (round < LINE_ROUNDS && step(round)) round++;
  let finished = round < LINE_ROUNDS;
  powerLines.push(...wireBundles(thin, angles, m, rgba, width, height));
  // The weaker lines, for fences only, later, a little at a time (while goOn() says so): the fences found then,
  // and whether all are done. (The 3D world asks when the computer has time, after the race has started.)
  const moreFences = (goOn) => {
    const from = fences.length;
    while (!finished && goOn()) {
      if (round >= FENCE_ROUNDS || !step(round)) finished = true;
      round++;
    }
    return { found: fences.slice(from), done: finished };
  };
  return { roads, powerLines: joinPieces(powerLines, m), fences: [...fences], moreFences };
}

/** A fence is at least this long (m) and at most this (one straight stretch) … */
const FENCE_MIN_METERS = 25;
const FENCE_MAX_METERS = 300;
/** … its ticks looked for this far (pixels) out to its sides … */
const FENCE_TICK_FROM = 3;
const FENCE_TICK_TO = 6;
/** … a tick a run of at most this many pixels along the line (a slanting one is a few) … */
const FENCE_TICK_RUN = 7;
/** … and at this spacing (m). */
const FENCE_SPACING = [12, 45];
/** A side black along more than this share of the line has another line beside it, not ticks. */
const FENCE_SIDE_MOST = 0.3;
/** How many long lines are looked for on a map. */
const LINE_ROUNDS = 90;
/** … and then how many more, for fences only (shorter and weaker lines). */
const FENCE_ROUNDS = 220;
/** The fewest pixels on a line looked at. */
const FENCE_LEAST_PIXELS = 45;

/**
 * A fence, from the ticks out to each side along a line: ticks at even spacing on one side and (nearly) none
 * on the other. Returns { side (1 or -1, the side the ticks are on), high } or null.
 */
function fenceOf(sideHits, t0, m) {
  const ticksOf = (hits) => {
    const out = [];
    for (let k = 0; k < hits.length; k++) {
      if (!hits[k]) continue;
      let e = k;
      while (e + 1 < hits.length && hits[e + 1]) e++;
      if (e - k + 1 <= FENCE_TICK_RUN) out.push(t0 + (k + e) / 2);
      k = e;
    }
    return out;
  };
  const sides = sideHits.map(ticksOf);
  // Black out to a side most of the way is another line beside it (a road's other edge), not ticks.
  const share = sideHits.map((hits) => hits.reduce((a, h) => a + h, 0) / Math.max(1, hits.length));
  if (Math.max(...share) > FENCE_SIDE_MOST) return null;
  for (const s of [0, 1]) {
    const mine = sides[s];
    const other = sides[1 - s];
    if (mine.length < 4 || other.length > mine.length * 0.3) continue;
    // Ticks in pairs (an impassable fence's, ISOM 518: two tags 0.6 mm apart every 2.5 mm, 9 and 37 m at
    // 1:15 000 and, enlarged 1.5 times, at 1:10 000): about every other gap under half the long ones.
    const gaps = [];
    for (let k = 1; k < mine.length; k++) gaps.push(mine[k] - mine[k - 1]);
    const long = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length * 0.75)];
    // (The short gaps all about as long, each between long ones: pairs, not ticks spaced unevenly.)
    const shorts = gaps.map((g, k) => (g < long * 0.5 ? k : -1)).filter((k) => k >= 0);
    const shortSorted = shorts.map((k) => gaps[k]).sort((a, b) => a - b);
    const typicalShort = shortSorted[Math.floor(shortSorted.length / 2)];
    const alike = shorts.every((k) => Math.abs(gaps[k] - typicalShort) <= typicalShort * 0.35 + 1);
    const apart = shorts.every((k, j) => j === 0 || k - shorts[j - 1] >= 2);
    const paired = gaps.length >= 3 && shorts.length >= gaps.length * 0.35 && alike && apart;
    const spots = paired ? mine.filter((_, k) => k === 0 || mine[k] - mine[k - 1] >= long * 0.5) : mine;
    const even = evenSpacing(spots, m, FENCE_SPACING);
    if (!even) continue;
    // High (ISOM 518) by its paired ticks; how thick the line is drawn depends on the map's scale.
    return { side: s === 0 ? 1 : -1, high: paired, posts: even.length };
  }
  return null;
}

/** Whether marks along a line are at about even spacing, within [least, most] m: the marks, or null. */
function evenSpacing(ticks, m, [least, most]) {
  if (ticks.length < 4) return null;
  const gaps = [];
  for (let k = 1; k < ticks.length; k++) gaps.push(ticks[k] - ticks[k - 1]);
  const typical = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)];
  if (typical * m < least || typical * m > most) return null;
  const even = gaps.filter((g) => Math.abs(g / typical - Math.round(g / typical)) < 0.3 && g / typical < 3.5).length;
  if (even < gaps.length * 0.65) return null;
  if (ticks.length < 0.55 * ((ticks[ticks.length - 1] - ticks[0]) / typical + 1)) return null;
  return ticks;
}

/** A line with ticks this thick (m) or more is a railway. */
const RAILWAY_METERS = 2.6;
/** Pieces of a power line on the same straight way, with gaps up to this long (m) where a trail or road crosses it, are one. */
const JOIN_GAP_METERS = 800;

/** Power lines in pieces, on the same straight way (at most 3° and 8 m apart), joined into one. */
function joinPieces(lines, m) {
  const out = lines.map((l) => ({ ...l }));
  let joined = true;
  while (joined) {
    joined = false;
    for (let i = 0; i < out.length && !joined; i++) {
      for (let j = i + 1; j < out.length && !joined; j++) {
        const a = out[i];
        const b = out[j];
        const angle = (l) => Math.atan2(l.y2 - l.y1, l.x2 - l.x1);
        let turn = Math.abs(angle(a) - angle(b)) % Math.PI;
        turn = Math.min(turn, Math.PI - turn);
        if (turn > 3 * Math.PI / 180) continue;
        if (Math.abs(across(a, b)) * m > 8) continue;
        const length = Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
        const ux = (a.x2 - a.x1) / length;
        const uy = (a.y2 - a.y1) / length;
        const at = (x, y) => (x - a.x1) * ux + (y - a.y1) * uy;
        const bt = [at(b.x1, b.y1), at(b.x2, b.y2)].sort((p, q) => p - q);
        const gap = Math.max(bt[0] - length, -bt[1], 0);
        if (gap * m > JOIN_GAP_METERS) continue;
        const lo = Math.min(0, bt[0]);
        const hi = Math.max(length, bt[1]);
        const x1 = a.x1 + ux * lo;
        const y1 = a.y1 + uy * lo;
        const x2 = a.x1 + ux * hi;
        const y2 = a.y1 + uy * hi;
        const span = hi - lo;
        // The pylons of both, where they stand, and more in a long gap between them.
        const spots = [...a.pylons.map((t) => t * length), ...b.pylons.map((t) => bt[0] + t * (bt[1] - bt[0]))]
          .map((t) => t - lo).sort((p, q) => p - q);
        const filled = [];
        for (const t of spots) {
          const last = filled[filled.length - 1];
          if (last !== undefined && t - last < 10 / m) continue;
          if (last !== undefined && (t - last) * m > 1.6 * PYLON_EVERY_METERS) {
            const n = Math.round((t - last) * m / PYLON_EVERY_METERS);
            for (let k = 1; k < n; k++) filled.push(last + (t - last) * k / n);
          }
          filled.push(t);
        }
        out[i] = { x1, y1, x2, y2, pylons: filled.map((t) => t / span) };
        out.splice(j, 1);
        joined = true;
      }
    }
  }
  return out;
}

/** Wires of a power line drawn one by one: at least this many thin lines side by side … */
const WIRES_AT_LEAST = 3;
/** … all within this far (m) of each other, across. */
const WIRES_SPREAD_METERS = 16;
/** Where the map shows no pylons on such a line, they stand this far apart (m). */
const PYLON_EVERY_METERS = 50;

/**
 * Power lines drawn as several thin black lines side by side (one for each wire, often on a yellow cleared
 * strip, the pylons little ticks across them): lines at the same angle, near each other, along the same stretch.
 * Each becomes one power line along their middle. North lines and fences stand alone, so are left out.
 */
function wireBundles(thin, angles, m, rgba, width, height) {
  const out = [];
  const taken = new Set();
  for (let i = 0; i < thin.length; i++) {
    if (taken.has(i)) continue;
    const bundle = [i];
    for (let j = i + 1; j < thin.length; j++) {
      if (taken.has(j)) continue;
      const da = Math.min(Math.abs(thin[i].angle - thin[j].angle), angles - Math.abs(thin[i].angle - thin[j].angle));
      if (da > 3) continue;
      if (bundle.some((k) => Math.abs(across(thin[k], thin[j])) * m <= WIRES_SPREAD_METERS && overlap(thin[k], thin[j]) > 0)) {
        bundle.push(j);
      }
    }
    if (bundle.length < WIRES_AT_LEAST) continue;
    // Along the first line's way, from where the bundle starts to where it ends, in its middle.
    const base = thin[i];
    const ux = base.x2 - base.x1;
    const uy = base.y2 - base.y1;
    const length = Math.hypot(ux, uy);
    const dx = ux / length;
    const dy = uy / length;
    let lo = Infinity;
    let hi = -Infinity;
    let side = 0;
    for (const k of bundle) {
      for (const p of [[thin[k].x1, thin[k].y1], [thin[k].x2, thin[k].y2]]) {
        const t = (p[0] - base.x1) * dx + (p[1] - base.y1) * dy;
        lo = Math.min(lo, t);
        hi = Math.max(hi, t);
      }
      side += across(base, thin[k]);
    }
    side /= bundle.length;
    const nx = -dy;
    const ny = dx;
    const line = { x1: base.x1 + dx * lo + nx * side, y1: base.y1 + dy * lo + ny * side,
      x2: base.x1 + dx * hi + nx * side, y2: base.y1 + dy * hi + ny * side };
    const span = hi - lo;
    const ticks = bundle.flatMap((k) => thin[k].ticks.map((p) => (p.x - base.x1) * dx + (p.y - base.y1) * dy - lo));
    ticks.sort((a, b) => a - b);
    const merged = [];
    for (const t of ticks) if (!merged.length || t - merged[merged.length - 1] > 3) merged.push(t);
    // The pylons: the ticks across the wires if they are at even spacing; without them, wires only on a strip
    // cleared for them (the yellow of open land between them, Arvidsjaur), else every PYLON_EVERY_METERS.
    // Lines side by side with brown between are a road's edges (Lillehammer), not wires.
    let pylons = evenTicks(merged, m);
    if (!pylons) {
      if (yellowShare(rgba, width, height, line) < 0.35) continue;
      const count = Math.max(1, Math.round(span * m / PYLON_EVERY_METERS));
      pylons = Array.from({ length: count + 1 }, (_, k) => (k / count) * span);
    }
    bundle.forEach((k) => taken.add(k));
    out.push({ ...line, pylons: pylons.map((t) => Math.max(0, Math.min(1, t / span))) });
  }
  return out;
}

/** Whether a line has water (the map's blue) along much of one side, a few pixels out: a shore. */
function waterBeside(rgba, width, height, line) {
  return colourBeside(rgba, width, height, line, (r, g, b) => b > 170 && r < 120);
}

/**
 * Whether a line has a private garden's olive (ISOM 527) along much of one side: its edge, with houses by it
 * (no fence's ticks).
 */
function gardenBeside(rgba, width, height, line) {
  return colourBeside(rgba, width, height, line, (r, g, b) => b < 110 && r > 100 && r < 215 && g > 110 && g < 215
    && Math.abs(r - g) < 45);
}

function colourBeside(rgba, width, height, line, test) {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  const nx = -(line.y2 - line.y1) / length;
  const ny = (line.x2 - line.x1) / length;
  for (const side of [1, -1]) {
    let water = 0;
    let count = 0;
    for (let t = 0; t <= length; t += 2) {
      const x = Math.round(line.x1 + (line.x2 - line.x1) * t / length + nx * side * 6);
      const y = Math.round(line.y1 + (line.y2 - line.y1) * t / length + ny * side * 6);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const i = (y * width + x) * 4;
      count++;
      if (test(rgba[i], rgba[i + 1], rgba[i + 2])) water++;
    }
    if (count && water / count > 0.4) return true;
  }
  return false;
}

/** How much of a line (its pixels, every 2) lies on the yellow of open land. */
function yellowShare(rgba, width, height, line) {
  const length = Math.hypot(line.x2 - line.x1, line.y2 - line.y1);
  let yellow = 0;
  let count = 0;
  const nx = -(line.y2 - line.y1) / length;
  const ny = (line.x2 - line.x1) / length;
  for (let t = 0; t <= length; t += 2) {
    for (const s of [-3, -1.5, 0, 1.5, 3]) {
      const x = Math.round(line.x1 + (line.x2 - line.x1) * t / length + nx * s);
      const y = Math.round(line.y1 + (line.y2 - line.y1) * t / length + ny * s);
      if (x < 0 || y < 0 || x >= width || y >= height) continue;
      const i = (y * width + x) * 4;
      const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
      // The wires themselves are not counted.
      if (isBlack(r, g, b)) continue;
      count++;
      // Open land: light orange-yellow (r high, g a little lower, b well below); a road's fill is browner.
      if (r > 230 && g > 120 && g < 240 && r - b > 70) yellow++;
    }
  }
  return count ? yellow / count : 0;
}

/** How far (pixels) line b's middle is to the side of line a. */
function across(a, b) {
  const ux = a.x2 - a.x1;
  const uy = a.y2 - a.y1;
  const length = Math.hypot(ux, uy);
  const mx = (b.x1 + b.x2) / 2;
  const my = (b.y1 + b.y2) / 2;
  return ((mx - a.x1) * -uy + (my - a.y1) * ux) / length;
}

/** How long (pixels) lines a and b go along the same stretch. */
function overlap(a, b) {
  const ux = a.x2 - a.x1;
  const uy = a.y2 - a.y1;
  const length = Math.hypot(ux, uy);
  const t1 = ((b.x1 - a.x1) * ux + (b.y1 - a.y1) * uy) / length;
  const t2 = ((b.x2 - a.x1) * ux + (b.y2 - a.y1) * uy) / length;
  return Math.min(length, Math.max(t1, t2)) - Math.max(0, Math.min(t1, t2));
}

/** The ticks, if they are a power line's: at least three, most of them at about the same spacing. */
function evenTicks(ticks, m) {
  if (ticks.length < 4) return null;
  const gaps = [];
  for (let k = 1; k < ticks.length; k++) gaps.push(ticks[k] - ticks[k - 1]);
  const sorted = [...gaps].sort((a, b) => a - b);
  const typical = sorted[Math.floor(sorted.length / 2)];
  const meters = typical * m;
  if (meters < PYLON_SPACING[0] || meters > PYLON_SPACING[1]) return null;
  const even = gaps.filter((g) => Math.abs(g / typical - Math.round(g / typical)) < 0.25 && g / typical < 3.5).length;
  if (even < gaps.length * 0.7) return null;
  // Most of the pylons there should be: not a few crossings of other lines that happen to look even.
  if (ticks.length < 0.6 * ((ticks[ticks.length - 1] - ticks[0]) / typical + 1)) return null;
  return ticks;
}


/** The bridge symbol is looked for this far (m) round a junction of trails … */
const BRIDGE_REACH_METERS = 30;
/** … its brackets each a short black piece this long (m) … */
const BRACKET_METERS = [3, 32];
/** … beside the trail on top, this far (m) from its middle. */
const BRACKET_SIDE_METERS = [1.5, 12];

/**
 * Bridges where two trails cross (ISSkiOM): the trail on top drawn between two brackets, short black lines
 * along its sides with their ends bent out, the other trail going under, through the brackets' open sides.
 * Looked for at the junctions of the trail network: black pieces round it that are short (not a road or a line
 * going on through), two of them on either side of one trail and along it. Returns [{ x, y (pixels), angle (the
 * way of the trail on top, radians on the map), over: [edge, …], under: [edge, …] }].
 */
export function findBridges(rgba, width, height, metersPerPixel, graph, building) {
  const m = metersPerPixel;
  const reach = Math.round(BRIDGE_REACH_METERS / m);
  const bridges = [];
  const isInk = (x, y) => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const i = y * width + x;
    return !building[i] && isBlack(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
  };
  graph.nodes.forEach((node, k) => {
    const edges = graph.edgesAt(k);
    if (edges.length < 3) return;
    const cx = Math.round(node.x);
    const cy = Math.round(node.y);
    // The black pieces in reach (8-connected), each with its pixels.
    const side = reach * 2 + 1;
    const seen = new Uint8Array(side * side);
    const pieces = [];
    for (let dy = -reach; dy <= reach; dy++) {
      for (let dx = -reach; dx <= reach; dx++) {
        const at = (dy + reach) * side + dx + reach;
        if (seen[at] || dx * dx + dy * dy > reach * reach || !isInk(cx + dx, cy + dy)) continue;
        const pixels = [];
        const stack = [[dx, dy]];
        seen[at] = 1;
        let out = false;
        while (stack.length) {
          const [px, py] = stack.pop();
          pixels.push([px, py]);
          if (px * px + py * py > (reach - 1.5) * (reach - 1.5)) out = true;
          for (let ny = -1; ny <= 1; ny++) {
            for (let nx = -1; nx <= 1; nx++) {
              const qx = px + nx;
              const qy = py + ny;
              if (qx * qx + qy * qy > reach * reach) continue;
              const qa = (qy + reach) * side + qx + reach;
              if (seen[qa] || !isInk(cx + qx, cy + qy)) continue;
              seen[qa] = 1;
              stack.push([qx, qy]);
            }
          }
        }
        // A piece going on out of reach is a line through (a road, a power line), not a bracket.
        if (out || pixels.length < 4) continue;
        pieces.push(pixels);
      }
    }
    // Each piece: where it is and which way it lies (its long axis).
    const shapes = [];
    for (const pixels of pieces) {
      let sx = 0;
      let sy = 0;
      for (const [x, y] of pixels) { sx += x; sy += y; }
      const mx = sx / pixels.length;
      const my = sy / pixels.length;
      let xx = 0;
      let yy = 0;
      let xy = 0;
      for (const [x, y] of pixels) { xx += (x - mx) ** 2; yy += (y - my) ** 2; xy += (x - mx) * (y - my); }
      const angle = 0.5 * Math.atan2(2 * xy, xx - yy);
      let longest = 0;
      for (const [x, y] of pixels) longest = Math.max(longest, Math.abs((x - mx) * Math.cos(angle) + (y - my) * Math.sin(angle)));
      const length = longest * 2 * m;
      if (length < BRACKET_METERS[0] || length > BRACKET_METERS[1]) continue;
      shapes.push({ mx, my, angle, length });
    }
    if (shapes.length < 2) return;
    // The ways out of the junction.
    const ways = edges.map((e) => {
      const edge = graph.edge(e);
      const from = edge.from === k;
      const q = edge.pointAt(from ? Math.min(edge.length, 10 / m) : Math.max(0, edge.length - 10 / m));
      return { edge: e, angle: Math.atan2(q.y - node.y, q.x - node.x) };
    });
    const lineTurn = (a, b) => {
      let d = Math.abs(a - b) % Math.PI;
      return Math.min(d, Math.PI - d);
    };
    // Two brackets on either side of a trail, lying along it.
    let best = null;
    for (const way of ways) {
      const ux = Math.cos(way.angle);
      const uy = Math.sin(way.angle);
      const along = shapes.filter((s) => {
        const across = Math.abs(-uy * s.mx + ux * s.my) * m;
        const ahead = Math.abs(ux * s.mx + uy * s.my) * m;
        return lineTurn(s.angle, way.angle) < 0.45 && across >= BRACKET_SIDE_METERS[0] && across <= BRACKET_SIDE_METERS[1]
          && ahead < 20;
      });
      // A pair: one on each side, about as long, across from each other.
      const pos = (s) => ({ across: -uy * s.mx + ux * s.my, ahead: (ux * s.mx + uy * s.my) * m, length: s.length });
      const lefts = along.map(pos).filter((s) => s.across < 0);
      const rights = along.map(pos).filter((s) => s.across > 0);
      const paired = lefts.some((l) => rights.some((r) => Math.max(l.length, r.length) < 1.8 * Math.min(l.length, r.length)
        && Math.abs(l.ahead - r.ahead) < 7));
      if (!paired) continue;
      const over = ways.filter((w) => lineTurn(w.angle, way.angle) < 0.5).map((w) => w.edge);
      const under = ways.filter((w) => lineTurn(w.angle, way.angle) > 0.8).map((w) => w.edge);
      if (over.length < 2 || under.length < 1) continue;
      if (!best || along.length > best.count) best = { node: k, x: node.x, y: node.y, angle: way.angle, over, under, count: along.length };
    }
    if (best) {
      delete best.count;
      bridges.push(best);
    }
  });
  return bridges;
}
