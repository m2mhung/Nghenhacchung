/**
 * Who sits where in the living room.
 *
 * `order` holds everybody: the first `front` people sit on the sofa, the others stand behind it.
 * You always have the first seat. Whoever speaks or writes comes forward and swaps with the person
 * on the sofa who has been quiet longest; nobody else moves, so faces stay where you left them.
 */
export interface Seating {
  order: string[];
  /** When each person was last heard, counted in turns. */
  heardAt: Record<string, number>;
  turn: number;
}

export const EMPTY_SEATING: Seating = { order: [], heardAt: {}, turn: 0 };

const NOBODY: ReadonlySet<string> = new Set();

function swap(order: readonly string[], a: number, b: number): string[] {
  const next = order.slice();
  [next[a], next[b]] = [next[b], next[a]];
  return next;
}

/** Brings the seats in line with the people who are here now. */
export function seatPeople(prev: Seating, ids: readonly string[], myId: string | undefined, front: number): Seating {
  const here = new Set(ids);
  const known = new Set(prev.order);
  const standing = [
    ...prev.order.slice(front).filter((id) => here.has(id)),
    ...ids.filter((id) => !known.has(id)),
  ];
  // Somebody left the sofa: the next person standing takes that seat.
  const sofa: string[] = [];
  for (const id of prev.order.slice(0, front)) {
    const next = here.has(id) ? id : standing.shift();
    if (next !== undefined) sofa.push(next);
  }
  let order = [...sofa, ...standing];
  const mine = myId === undefined ? -1 : order.indexOf(myId);
  if (mine > 0) order = swap(order, 0, mine);

  if (order.length === prev.order.length && order.every((id, i) => id === prev.order[i])) return prev;
  const heardAt: Record<string, number> = {};
  for (const id of order) if (prev.heardAt[id]) heardAt[id] = prev.heardAt[id];
  return { ...prev, order, heardAt };
}

/** Somebody was heard. `busy` are the people talking right now: they keep their seat if possible. */
export function bringForward(prev: Seating, id: string, front: number, busy: ReadonlySet<string> = NOBODY): Seating {
  const at = prev.order.indexOf(id);
  if (at < 0) return prev;
  const turn = prev.turn + 1;
  const heardAt = { ...prev.heardAt, [id]: turn };
  if (at < front) return { ...prev, heardAt, turn };

  const others = prev.order.slice(1, front);
  const quiet = others.filter((other) => !busy.has(other));
  // Everybody on the sofa is talking: stay behind it rather than push one of them away.
  if (quiet.length === 0) return { ...prev, heardAt, turn };
  const makesRoom = quiet.reduce((a, b) => ((prev.heardAt[b] ?? 0) < (prev.heardAt[a] ?? 0) ? b : a));
  return { order: swap(prev.order, at, prev.order.indexOf(makesRoom)), heardAt, turn };
}

export interface StandingRows {
  /** How many people stand in each row, the furthest row first. */
  rows: number[];
  /** People who do not fit; the last place then shows "+N". */
  hidden: number;
}

/** Splits the people behind the sofa into at most `maxRows` rows of `perRow` places. */
export function standingRows(count: number, perRow: number, maxRows = 2): StandingRows {
  if (count <= 0 || maxRows <= 0) return { rows: [], hidden: Math.max(0, count) };
  const places = perRow * maxRows;
  const crowded = count > places;
  const shown = crowded ? places - 1 : count;
  const cells = crowded ? places : count;
  const far = cells > perRow ? Math.floor(cells / 2) : 0;
  return { rows: far ? [far, shown - far] : [shown], hidden: count - shown };
}
