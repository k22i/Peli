import { describe, expect, it } from "vite-plus/test";

import {
  backDistance,
  holdAfter,
  idle,
  reduce,
  type GestureContext,
  type GestureEvent,
  type GestureOutput,
  type GestureState,
} from "./player-gestures";

const ctx: GestureContext = {
  width: 800,
  height: 400,
  insets: { top: 20, right: 20, bottom: 20, left: 20 },
  brightness: 0.5,
  volume: 0.5,
  position: 120,
  duration: 600,
  levels: true,
  seek: true,
  hold: true,
};

function run(events: GestureEvent[], custom: Partial<GestureContext> = {}) {
  let state: GestureState = idle;
  let points = new Map<number, { x: number; y: number }>();
  const outs: GestureOutput[] = [];
  const full = { ...ctx, ...custom };
  for (const event of events) {
    const step = reduce(state, points, event, full);
    state = step.state;
    points = step.points;
    if (step.out) outs.push(step.out);
  }
  return { state, outs };
}

describe("player-gestures", () => {
  it("keeps left vertical swipe for brightness and right vertical swipe for volume", () => {
    const left = run([
      { type: "down", id: 1, x: 100, y: 200, t: 0 },
      { type: "move", id: 1, x: 100, y: 120 },
      { type: "up", id: 1, t: 100 },
    ]);
    const leftOut = left.outs[0];
    expect(leftOut).toMatchObject({ type: "level", side: "brightness" });
    expect(leftOut?.type === "level" ? leftOut.value : -1).toBeGreaterThan(0.5);
    expect(left.outs.at(-1)).toEqual({ type: "level-end", side: "brightness" });

    const right = run([
      { type: "down", id: 2, x: 700, y: 200, t: 0 },
      { type: "move", id: 2, x: 700, y: 280 },
      { type: "up", id: 2, t: 100 },
    ]);
    const rightOut = right.outs[0];
    expect(rightOut).toMatchObject({ type: "level", side: "volume" });
    expect(rightOut?.type === "level" ? rightOut.value : 2).toBeLessThan(0.5);
    expect(right.outs.at(-1)).toEqual({ type: "level-end", side: "volume" });
  });

  it("drags from the top-left corner to go back, even inside safe-area margins", () => {
    const { state, outs } = run([
      { type: "down", id: 1, x: 12, y: 16, t: 0 },
      { type: "move", id: 1, x: 48, y: 24 },
      { type: "move", id: 1, x: 12 + backDistance + 8, y: 32 },
      { type: "up", id: 1, t: 160 },
    ]);
    expect(state).toEqual(idle);
    expect(outs[0]).toMatchObject({ type: "back-drag", armed: false, bump: false });
    expect(outs[1]).toEqual({ type: "back-drag", progress: 1, armed: true, bump: true });
    expect(outs[2]).toEqual({ type: "back" });
  });

  it("cancels top-left drag back if released before arming", () => {
    const { outs } = run([
      { type: "down", id: 1, x: 30, y: 40, t: 0 },
      { type: "move", id: 1, x: 60, y: 45 },
      { type: "up", id: 1, t: 120 },
    ]);
    expect(outs[0]).toMatchObject({ type: "back-drag", armed: false });
    expect(outs[1]).toEqual({ type: "back-cancel" });
  });

  it("keeps vertical brightness swipe working when starting in the lower top-left corner", () => {
    const { outs } = run([
      { type: "down", id: 1, x: 50, y: 70, t: 0 },
      { type: "move", id: 1, x: 52, y: 150 },
      { type: "up", id: 1, t: 120 },
    ]);
    expect(outs[0]).toMatchObject({ type: "level", side: "brightness" });
  });

  it("flags cancelling when a horizontal seek returns near its start", () => {
    const { outs } = run([
      { type: "down", id: 1, x: 300, y: 200, t: 0 },
      { type: "move", id: 1, x: 420, y: 200 },
      { type: "move", id: 1, x: 304, y: 200 },
      { type: "up", id: 1, t: 200 },
    ]);
    expect(outs[0]).toMatchObject({ type: "scrub", cancelling: false });
    expect(outs[1]).toMatchObject({ type: "scrub", cancelling: true });
    expect(outs[2]).toEqual({ type: "seek-cancel", from: 120 });
  });

  it("triggers hold-for-2x after holdAfter ms", () => {
    const { outs } = run([
      { type: "down", id: 1, x: 400, y: 200, t: 0 },
      { type: "tick", t: holdAfter },
      { type: "up", id: 1, t: holdAfter + 300 },
    ]);
    expect(outs).toEqual([{ type: "hold" }, { type: "hold-end" }]);
  });
});
