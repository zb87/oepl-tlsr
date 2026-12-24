import { useId, useRef } from 'react';
import { ChevronDown, Send, Zap } from 'lucide-react';
import type { TagWithBindingDto } from '../../../shared/types';

export const CAP_SUPPORTS_SELECTIVE = 0x20;

interface PushSplitButtonProps {
  tag: TagWithBindingDto;
  disabled: boolean;
  label?: string;
  onPush: (mode: 'full' | 'selective') => void;
}

export function PushSplitButton({
  tag,
  disabled,
  label = 'Push Now',
  onPush,
}: PushSplitButtonProps) {
  const rawId = useId();
  const safeId = rawId.replace(/[^a-zA-Z0-9_-]/g, '');
  const popoverId = `push-split-pop-${safeId}`;
  const anchorName = `--push-split-${safeId}`;
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const supportsSelective = (tag.capabilities & CAP_SUPPORTS_SELECTIVE) !== 0;

  const handleToggle = (e: React.ToggleEvent<HTMLDivElement>) => {
    if (e.newState !== 'open') return;
    if (
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('position-area: block-end')
    ) {
      return;
    }
    const trigger = triggerRef.current;
    const pop = popoverRef.current;
    if (!trigger || !pop) return;
    const rect = trigger.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const gap = 5;
    let top = rect.bottom + gap;
    if (top + popRect.height > window.innerHeight - 8) {
      top = Math.max(8, rect.top - popRect.height - gap);
    }
    const left = Math.min(
      Math.max(8, rect.left),
      Math.max(8, window.innerWidth - popRect.width - 8)
    );
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
  };

  const handleSelect = (mode: 'full' | 'selective') => {
    popoverRef.current?.hidePopover?.();
    onPush(mode);
  };

  return (
    <div className="split-btn">
      <button
        type="button"
        className="btn btn-primary btn-sm split-btn-main"
        disabled={disabled}
        onClick={() => onPush('full')}
        title="Force a full-screen refresh (G5 0x31)"
      >
        <Send size={13} /> {label}
      </button>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-primary btn-sm split-btn-toggle"
        disabled={disabled}
        popoverTarget={popoverId}
        aria-label="More push options"
        title="More push options"
        style={{ anchorName } as React.CSSProperties}
      >
        <ChevronDown size={13} />
      </button>
      <div
        id={popoverId}
        ref={popoverRef}
        popover="auto"
        className="split-btn-popover"
        style={{ positionAnchor: anchorName } as React.CSSProperties}
        onToggle={handleToggle}
      >
        <button
          type="button"
          className="split-btn-option"
          onClick={() => handleSelect('full')}
        >
          <span className="split-btn-option-title">
            <Send size={13} /> Full Refresh (Push Now)
          </span>
          <span className="split-btn-option-desc">
            Always send a complete full-screen frame (0x31).
          </span>
        </button>
        <button
          type="button"
          className="split-btn-option"
          disabled={!supportsSelective}
          onClick={() => handleSelect('selective')}
        >
          <span className="split-btn-option-title">
            <Zap size={13} /> Test Selective Refresh
          </span>
          <span className="split-btn-option-desc">
            {supportsSelective
              ? 'Send 2-bit Selective G5 (0x32) delta of changed regions only.'
              : 'Unsupported on this tag firmware (requires CAP_SUPPORTS_SELECTIVE).'}
          </span>
        </button>
      </div>
    </div>
  );
}
