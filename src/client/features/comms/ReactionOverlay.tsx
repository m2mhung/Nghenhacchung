import React from 'react';

export interface FloatingReactionBubble {
  id: string;
  emoji: string;
  senderName: string;
  leftPercent: number;
}

export interface ReactionOverlayProps {
  reactions: FloatingReactionBubble[];
}

export function ReactionOverlay({ reactions }: ReactionOverlayProps): React.ReactElement {
  return (
    <div
      data-testid="reaction-overlay"
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden"
    >
      {reactions.map((item) => (
        <div
          key={item.id}
          data-testid="floating-reaction"
          style={{ left: `${item.leftPercent}%` }}
          className="animate-float-reaction absolute bottom-14 flex -translate-x-1/2 flex-col items-center gap-0.5"
        >
          <span className="text-2xl drop-shadow-md">{item.emoji}</span>
          <span className="rounded-full bg-slate-900/90 px-2 py-0.5 text-[10px] font-medium text-slate-200 shadow">
            {item.senderName}
          </span>
        </div>
      ))}
    </div>
  );
}

export default ReactionOverlay;
