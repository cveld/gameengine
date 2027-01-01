// The two strips of the timeline on the dancing links page: the whole search (how deep it is, with its
// guesses and dead ends) and, around where we are, one bar per move.
import type { Step } from "./dlx";
import type { Trace } from "./dlx-trace";

export const MOVE_COLORS: Record<Step["type"], string> = {
  choose: "#6f42c1", cover: "#adb5bd", uncover: "#fd7e14", place: "#0d6efd", remove: "#dc3545", dead: "#212529", solved: "#198754"
};
export const MOVE_NAMES: Record<Step["type"], string> = {
  choose: "Choose", cover: "Cover", uncover: "Uncover", place: "Try", remove: "Take out", dead: "Dead end", solved: "Solved"
};
/** Width of one move in the close-up. */
export const BAR = 7;

function prepare(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; width: number; height: number } | undefined {
  const width = canvas.clientWidth, height = canvas.clientHeight, ratio = window.devicePixelRatio || 1;
  if (!width || !height) return undefined;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const ctx = canvas.getContext("2d")!;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

/** The deepest the search gets in each pixel column; computed once per recording and width. */
const profiles = new WeakMap<Trace, { length: number; depths: number[] }>();

function profile(trace: Trace, width: number): number[] {
  const known = profiles.get(trace);
  if (known?.length === trace.length && known.depths.length === width) return known.depths;
  const out = Array<number>(width).fill(0);
  for (let p = 0; p <= trace.length; p++) {
    const x = Math.min(width - 1, Math.floor((p / Math.max(1, trace.length)) * width));
    out[x] = Math.max(out[x], trace.depthAt(p));
  }
  profiles.set(trace, { length: trace.length, depths: out });
  return out;
}

export function drawOverview(canvas: HTMLCanvasElement, trace: Trace): void {
  const surface = prepare(canvas);
  if (!surface) return;
  const { ctx, height } = surface, width = Math.floor(surface.width), marks = 8;
  const x = (p: number) => (p / Math.max(1, trace.length)) * (width - 2) + 1;
  ctx.fillStyle = "#9ec5fe";
  profile(trace, width).forEach((depth, i) => {
    const h = (depth / Math.max(1, trace.maxDepth)) * (height - marks);
    ctx.fillRect(i, height - h, 1, h);
  });
  const mark = (positions: number[], color: string, y: number) => {
    ctx.fillStyle = color;
    // A long search has tens of thousands of them: one mark per pixel is all that can be seen.
    let last = -1;
    for (const p of positions) {
      const at = Math.round(x(p));
      if (at === last) continue;
      last = at;
      ctx.fillRect(at - 0.5, y, 1.5, 3);
    }
  };
  mark(trace.events.guess, "#ffc107", 0);
  mark(trace.events.dead, "#dc3545", 4);
  ctx.fillStyle = "#198754";
  for (const p of trace.events.solved) ctx.fillRect(x(p) - 1.5, 0, 3, height);
  ctx.fillStyle = "#212529";
  ctx.fillRect(x(trace.position) - 1, 0, 2, height);
}

/** One bar per move, the current one in the middle; its height is the depth of the search. */
export function drawCloseUp(canvas: HTMLCanvasElement, trace: Trace): void {
  const surface = prepare(canvas);
  if (!surface) return;
  const { ctx, width, height } = surface, middle = width / 2;
  const reach = Math.ceil(middle / BAR) + 1;
  for (let p = Math.max(1, trace.position - reach); p <= Math.min(trace.length, trace.position + reach); p++) {
    const h = 8 + (trace.depthAt(p) / Math.max(1, trace.maxDepth)) * (height - 12);
    ctx.globalAlpha = p <= trace.position ? 1 : 0.45;
    ctx.fillStyle = MOVE_COLORS[trace.typeAt(p)!];
    ctx.fillRect(middle + (p - trace.position) * BAR - BAR / 2, height - h, BAR - 1, h);
  }
  ctx.globalAlpha = 1;
  ctx.strokeStyle = "#212529";
  ctx.lineWidth = 1.5;
  ctx.strokeRect(middle - BAR / 2 - 0.5, 1, BAR, height - 2);
}
