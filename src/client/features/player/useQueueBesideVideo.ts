import { type RefObject, useLayoutEffect, useState } from 'react';

/** Room for the heading and one and a half songs: with less, the queue is easier to use below the card. */
const MIN_HEIGHT_PX = 130;
const MIN_WIDTH_PX = 260;
const GAPS_PX = 20;

/**
 * On a big screen the video is much taller than the title and the controls beside it.
 * True when what is left over next to the video can hold the queue.
 */
export function useQueueBesideVideo(cardRef: RefObject<HTMLElement | null>, videoOpen: boolean): boolean {
  const [beside, setBeside] = useState(false);

  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card || !videoOpen || typeof ResizeObserver === 'undefined') {
      setBeside(false);
      return;
    }
    // None of these three changes size with the place of the queue, so the answer cannot flip back and forth.
    const parts = ['[data-testid="player-adapter-stage"]', '.nnc-np-info', '.nnc-np-controls']
      .map((selector) => card.querySelector<HTMLElement>(selector));
    const measure = () => {
      const [stage, info, controls] = parts;
      if (!stage || !info || !controls) return setBeside(false);
      const freePx = stage.offsetHeight - info.offsetHeight - controls.offsetHeight - GAPS_PX;
      setBeside(getComputedStyle(card).display === 'grid' && controls.offsetWidth >= MIN_WIDTH_PX && freePx >= MIN_HEIGHT_PX);
    };
    measure();
    const observer = new ResizeObserver(measure);
    for (const element of [card, ...parts]) if (element) observer.observe(element);
    return () => observer.disconnect();
  }, [cardRef, videoOpen]);

  return beside;
}
