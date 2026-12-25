import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { t } from '../../i18n/index.js';

/** Top of the side panel, with the way back to the room. */
export function PanelBar({ title, onClose }: { title: string; onClose: () => void }): React.ReactElement {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus({ preventScroll: true }), []);
  return (
    <div className="nnc-lr-panelbar">
      <h2>{title}</h2>
      <button ref={close} type="button" data-testid="living-close-panel" onClick={onClose}>
        <X aria-hidden="true" />
        {t('Đóng')}
      </button>
    </div>
  );
}
