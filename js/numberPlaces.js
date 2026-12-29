// Where the control numbers go on the map, so that they hide no trails (ISSkiOM).
import { TrailType } from './course.js';

/**
 * Where to put each control's number (its middle, on the map): of eight places round the circle, at a distance
 * for a label some `size` map pixels across, the one over the fewest trail pixels and away from the course's
 * legs; ties go to the first tried, below and to the right as before.
 */
export function placeNumbers(course, layout, size) {
  const { start, controls, finish, controlRadius } = layout;
  const stops = [start, ...controls, finish];
  const nearLeg = (x, y, reach) => {
    for (let i = 1; i < stops.length; i++) {
      const a = stops[i - 1];
      const b = stops[i];
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / Math.max(1e-9, dx * dx + dy * dy)));
      if (Math.hypot(a.x + dx * t - x, a.y + dy * t - y) < reach) return true;
    }
    return false;
  };
  return controls.map((c) => {
    const reach = controlRadius * 0.9 + size * 0.55;
    let best = null;
    for (let k = 0; k < 8; k++) {
      const angle = Math.PI / 4 + k * Math.PI / 4;
      const x = c.x + Math.cos(angle) * reach;
      const y = c.y + Math.sin(angle) * reach;
      let cost = k * 0.01;
      for (let sy = -1; sy <= 1; sy++) {
        for (let sx = -2; sx <= 2; sx++) {
          if (course.trailAt(x + sx * size * 0.22, y + sy * size * 0.3) !== TrailType.NONE) cost += 1;
        }
      }
      if (nearLeg(x, y, size * 0.5)) cost += 6;
      if (controls.some((o) => o !== c && Math.hypot(o.x - x, o.y - y) < controlRadius + size * 0.4)) cost += 6;
      if (!best || cost < best.cost) best = { x, y, cost };
    }
    return { x: best.x, y: best.y };
  });
}
