// The green grid (an open ski area, as a stadium) read from the map image, for maps whose trail picture lacks it
// (one made from an OCAD file's trail symbols only). On the map it is green lines crossing at a slant (over white
// or yellow):
// across a few meters of it, every row and every column of pixels meets the green more than once. A trail is one
// line (one run of green across it), and a dashed trail along a row has its many runs in that row only.

/** The window looked through (pixels each way from the middle). */
const REACH = 5;
/** At least this share of the window's rows, and of its columns, cross two or more green lines … */
const CROSSED_SHARE = 0.6;
/** … with green this share of it (the rest is the ground under the grid: white, yellow or other). */
const GREEN_SHARE = [0.18, 0.72];
/** Grid areas smaller than this (m²) are left out: a few crossing trails, not an area. */
const MIN_AREA = 400;

function isGreen(rgba, i) {
  return rgba[i + 1] > rgba[i] + 40 && rgba[i + 1] > rgba[i + 2] + 20;
}

/**
 * The grid's pixels as a mask (1 = grid), or null if there is none.
 * @param rgba the map's pixels
 */
export function findSkiGrid(rgba, width, height, metersPerPixel) {
  const n = width * height;
  const green = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (isGreen(rgba, i * 4)) green[i] = 1;
  // Each row's and column's green runs, counted by summed tables: the starts of runs along rows (a green pixel
  // with no green left of it) and along columns (none above it).
  const rowStart = new Uint8Array(n);
  const colStart = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!green[i]) continue;
      if (x === 0 || !green[i - 1]) rowStart[i] = 1;
      if (y === 0 || !green[i - width]) colStart[i] = 1;
    }
  }
  const side = 2 * REACH + 1;
  const area = side * side;
  // Summed areas of green, for its share in a window.
  const sum = (mask) => {
    const s = new Int32Array((width + 1) * (height + 1));
    for (let y = 0; y < height; y++) {
      let row = 0;
      for (let x = 0; x < width; x++) {
        row += mask[y * width + x];
        s[(y + 1) * (width + 1) + x + 1] = s[y * (width + 1) + x + 1] + row;
      }
    }
    return s;
  };
  const greens = sum(green);
  const box = (s, x0, y0, x1, y1) => s[y1 * (width + 1) + x1] - s[y0 * (width + 1) + x1]
    - s[y1 * (width + 1) + x0] + s[y0 * (width + 1) + x0];
  // Runs in each row segment of the window: prefix sums of rowStart along rows, and of colStart along columns.
  const rowRuns = new Int32Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rowRuns[y * (width + 1) + x + 1] = rowRuns[y * (width + 1) + x] + rowStart[y * width + x];
  }
  const colRuns = new Int32Array(width * (height + 1));
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) colRuns[(y + 1) * width + x] = colRuns[y * width + x] + colStart[y * width + x];
  }
  const grid = new Uint8Array(n);
  let any = false;
  for (let y = REACH; y < height - REACH; y++) {
    for (let x = REACH; x < width - REACH; x++) {
      const g = box(greens, x - REACH, y - REACH, x + REACH + 1, y + REACH + 1) / area;
      if (g < GREEN_SHARE[0] || g > GREEN_SHARE[1]) continue;
      let rows = 0;
      for (let yy = y - REACH; yy <= y + REACH; yy++) {
        // A run that began left of the window but goes on into it counts too.
        let runs = rowRuns[yy * (width + 1) + x + REACH + 1] - rowRuns[yy * (width + 1) + x - REACH];
        if (green[yy * width + x - REACH] && !rowStart[yy * width + x - REACH]) runs++;
        if (runs >= 2) rows++;
      }
      if (rows < CROSSED_SHARE * side) continue;
      let cols = 0;
      for (let xx = x - REACH; xx <= x + REACH; xx++) {
        let runs = colRuns[(y + REACH + 1) * width + xx] - colRuns[(y - REACH) * width + xx];
        if (green[(y - REACH) * width + xx] && !colStart[(y - REACH) * width + xx]) runs++;
        if (runs >= 2) cols++;
      }
      if (cols < CROSSED_SHARE * side) continue;
      grid[y * width + x] = 1;
      any = true;
    }
  }
  if (!any) return null;
  // Out to the window's reach round what was found (the area's edge), and only larger areas.
  const grown = new Uint8Array(n);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!grid[y * width + x]) continue;
      for (let dy = -REACH; dy <= REACH; dy++) {
        for (let dx = -REACH; dx <= REACH; dx++) {
          const xx = x + dx;
          const yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < width && yy < height) grown[yy * width + xx] = 1;
        }
      }
    }
  }
  const minPixels = MIN_AREA / (metersPerPixel * metersPerPixel);
  const seen = new Uint8Array(n);
  const stack = [];
  let kept = false;
  for (let start = 0; start < n; start++) {
    if (!grown[start] || seen[start]) continue;
    const piece = [];
    stack.push(start);
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop();
      piece.push(i);
      const x = i % width;
      for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
        if (j >= 0 && j < n && grown[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    if (piece.length < minPixels) for (const i of piece) grown[i] = 0;
    else kept = true;
  }
  return kept ? grown : null;
}
