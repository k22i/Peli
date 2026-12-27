// How useAhead (lib/player) tells that mpv caught up with what was asked.
export const same = <T>(a: T, b: T) => a === b;
export const near = (a: number, b: number) => Math.abs(a - b) < 1.5;
