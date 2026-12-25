import { describe, expect, it } from 'vitest';
import {
  EMPTY_SEATING,
  bringForward,
  seatPeople,
  standingRows,
} from '../../../src/client/features/living-room/seating';

const people = (n: number) => Array.from({ length: n }, (_, i) => `p${i}`);

describe('living room seats', () => {
  it('gives you the first seat wherever you are in the list', () => {
    const seats = seatPeople(EMPTY_SEATING, ['a', 'b', 'me', 'c'], 'me', 5);
    expect(seats.order).toEqual(['me', 'b', 'a', 'c']);
  });

  it('keeps everybody in place when a newcomer arrives', () => {
    const before = seatPeople(EMPTY_SEATING, ['me', 'a', 'b'], 'me', 5);
    expect(seatPeople(before, ['x', 'me', 'b', 'a'], 'me', 5).order).toEqual(['me', 'a', 'b', 'x']);
  });

  it('returns the same object when nothing changed, so nothing is drawn again', () => {
    const before = seatPeople(EMPTY_SEATING, ['me', 'a'], 'me', 5);
    expect(seatPeople(before, ['a', 'me'], 'me', 5)).toBe(before);
  });

  it('gives a free sofa seat to the first person standing and moves nobody else', () => {
    const before = seatPeople(EMPTY_SEATING, people(8), 'p0', 5);
    const after = seatPeople(before, people(8).filter((id) => id !== 'p2'), 'p0', 5);
    expect(after.order).toEqual(['p0', 'p1', 'p5', 'p3', 'p4', 'p6', 'p7']);
  });

  it('closes the gap when nobody is standing', () => {
    const before = seatPeople(EMPTY_SEATING, people(4), 'p0', 5);
    expect(seatPeople(before, ['p0', 'p2', 'p3'], 'p0', 5).order).toEqual(['p0', 'p2', 'p3']);
  });

  it('swaps a speaker with whoever has been quiet longest', () => {
    let seats = seatPeople(EMPTY_SEATING, people(8), 'p0', 5);
    for (const id of ['p1', 'p2', 'p4']) seats = bringForward(seats, id, 5);
    const after = bringForward(seats, 'p7', 5);
    expect(after.order).toEqual(['p0', 'p1', 'p2', 'p7', 'p4', 'p5', 'p6', 'p3']);
    // p7 has just been heard, so the next one takes the seat of p1.
    expect(bringForward(after, 'p5', 5).order[1]).toBe('p5');
  });

  it('never takes your own seat or the seat of someone who is talking', () => {
    const seats = seatPeople(EMPTY_SEATING, people(7), 'p0', 5);
    const after = bringForward(seats, 'p6', 5, new Set(['p1', 'p2', 'p6']));
    expect(after.order[3]).toBe('p6');
    const allTalk = bringForward(seats, 'p6', 5, new Set(['p1', 'p2', 'p3', 'p4', 'p6']));
    expect(allTalk.order).toEqual(seats.order);
  });

  it('ignores somebody who has already left', () => {
    const seats = seatPeople(EMPTY_SEATING, people(3), 'p0', 5);
    expect(bringForward(seats, 'gone', 5)).toBe(seats);
  });

  it('loses nobody, whatever happens in the room', () => {
    let seats = EMPTY_SEATING;
    let here = people(12);
    for (let step = 0; step < 200; step += 1) {
      const front = step % 3 === 0 ? 4 : 5;
      if (step % 7 === 0) here = here.filter((_, i) => i !== (step * 5) % here.length || i === 0);
      if (step % 5 === 0) here = [...here, `n${step}`];
      seats = seatPeople(seats, here, 'p0', front);
      seats = bringForward(seats, here[(step * 11) % here.length], front);
      expect([...seats.order].sort()).toEqual([...here].sort());
      expect(seats.order[0]).toBe('p0');
    }
  });
});

describe('people behind the sofa', () => {
  it('uses one row until it is full, then two even ones', () => {
    expect(standingRows(0, 13)).toEqual({ rows: [], hidden: 0 });
    expect(standingRows(13, 13)).toEqual({ rows: [13], hidden: 0 });
    expect(standingRows(17, 13)).toEqual({ rows: [8, 9], hidden: 0 });
    expect(standingRows(26, 13)).toEqual({ rows: [13, 13], hidden: 0 });
  });

  it('counts the rest on the last place', () => {
    expect(standingRows(55, 13)).toEqual({ rows: [13, 12], hidden: 30 });
    expect(standingRows(20, 6, 1)).toEqual({ rows: [5], hidden: 15 });
    expect(standingRows(8, 5, 0)).toEqual({ rows: [], hidden: 8 });
  });

  it('accounts for every person at every size', () => {
    for (let count = 0; count < 80; count += 1) {
      for (const perRow of [4, 6, 13]) {
        for (const maxRows of [0, 1, 2]) {
          const { rows, hidden } = standingRows(count, perRow, maxRows);
          expect(rows.reduce((a, b) => a + b, 0) + hidden).toBe(count);
          rows.forEach((n, i) => expect(n + (hidden && i === rows.length - 1 ? 1 : 0)).toBeLessThanOrEqual(perRow));
        }
      }
    }
  });
});
