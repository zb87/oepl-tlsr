import { useEffect, useId, useRef, useState } from 'react';
import { Maximize2, Sparkles } from 'lucide-react';
import { formatIconSizeSummary, normalizeIconSize } from '../../../shared/fonts';
import type { IconSizeValue } from '../../../shared/types';

interface IconSizePickerDialogProps {
  open: boolean;
  label: string;
  value: IconSizeValue;
  optimizedSizes: number[];
  presetSizes?: number[];
  min?: number;
  max?: number;
  onApply: (next: IconSizeValue) => void;
  onClose: () => void;
}

export function IconSizePickerDialog({
  open,
  label,
  value,
  optimizedSizes,
  presetSizes,
  min = 12,
  max = 112,
  onApply,
  onClose,
}: IconSizePickerDialogProps) {
  const uid = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<IconSizeValue>(() => normalizeIconSize(value, 'auto', min, max));
  const [sizeText, setSizeText] = useState<string>(() => {
    const norm = normalizeIconSize(value, 'auto', min, max);
    return norm === 'auto' ? '' : String(norm);
  });

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      const norm = normalizeIconSize(value, 'auto', min, max);
      setDraft(norm);
      setSizeText(norm === 'auto' ? '' : String(norm));
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close('closed');
    }
  }, [open, value, min, max]);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    const handleCancel = (e: Event) => {
      e.preventDefault();
      onClose();
    };
    dlg.addEventListener('cancel', handleCancel);
    return () => dlg.removeEventListener('cancel', handleCancel);
  }, [onClose]);

  const parsedSize = (() => {
    const trimmed = sizeText.trim();
    if (!trimmed) return { valid: true, value: 'auto' as const };
    if (!/^\d+$/.test(trimmed)) return { valid: false, value: null };
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < min || n > max) return { valid: false, value: null };
    return { valid: true, value: n };
  })();

  const sizeError = !parsedSize.valid ? `Enter an icon size between ${min} and ${max} px.` : null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (sizeError) return;
    onApply(parsedSize.valid && parsedSize.value !== null ? parsedSize.value : 'auto');
    onClose();
  };

  const optSet = new Set(optimizedSizes);
  const extraPresets = (presetSizes ?? []).filter((sz) => !optSet.has(sz));

  return (
    <dialog ref={dialogRef} aria-labelledby={`${uid}-title`}>
      <div className="dialog-head">
        <h1 id={`${uid}-title`}>
          <Maximize2 size={17} style={{ verticalAlign: '-3px', marginRight: 6 }} />
          Icon Size — {label}
        </h1>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <form onSubmit={handleSubmit}>
        <div className="dialog-body form-grid">
          <div className="field">
            <label>Automatic Fit</label>
            <div className="filter-bar">
              <button
                type="button"
                className={`chip ${draft === 'auto' && sizeText.trim() === '' ? 'active' : ''}`}
                onClick={() => {
                  setSizeText('');
                  setDraft('auto');
                }}
              >
                Auto (Adapts to Tile)
              </button>
            </div>
            <span className="hint">Recommended default — automatically picks the best crisp size for the tile box.</span>
          </div>

          <div className="field">
            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
              <Sparkles size={14} />
              Optimized E-Paper Sizes (Recommended)
            </label>
            <div className="filter-bar">
              {optimizedSizes.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={`chip chip-optimized ${parsedSize.valid && parsedSize.value === sz ? 'active' : ''}`}
                  onClick={() => {
                    setSizeText(String(sz));
                    setDraft(sz);
                  }}
                >
                  ★ {sz}px
                </button>
              ))}
            </div>
            <span className="hint">
              Highlighted sizes use pixel-aligned or stroke-tuned artwork for sharpest monochrome/BWR rendering.
            </span>
          </div>

          {extraPresets.length > 0 && (
            <div className="field">
              <label>Other Preset Sizes</label>
              <div className="filter-bar">
                {extraPresets.map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    className={`chip ${parsedSize.valid && parsedSize.value === sz ? 'active' : ''}`}
                    onClick={() => {
                      setSizeText(String(sz));
                      setDraft(sz);
                    }}
                  >
                    {sz}px
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="field">
            <label htmlFor={`${uid}-custom-sz`}>
              Custom Size ({min}–{max} px)
            </label>
            <input
              id={`${uid}-custom-sz`}
              type="text"
              inputMode="numeric"
              className={sizeError ? 'input-invalid' : undefined}
              placeholder={`Auto (${min}–${max})`}
              value={sizeText}
              onChange={(e) => {
                const raw = e.target.value;
                setSizeText(raw);
                const trimmed = raw.trim();
                if (!trimmed) {
                  setDraft('auto');
                } else if (/^\d+$/.test(trimmed)) {
                  const n = Number(trimmed);
                  if (n >= min && n <= max) {
                    setDraft(n);
                  }
                }
              }}
            />
            {sizeError && (
              <span className="field-warning" role="alert">
                {sizeError}
              </span>
            )}
            <span className="hint">Enter any pixel size if an exact layout dimension is needed.</span>
          </div>
        </div>

        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={Boolean(sizeError)}>
            Apply Size
          </button>
        </div>
      </form>
    </dialog>
  );
}

interface IconSizeFieldButtonProps {
  fieldKey: string;
  label: string;
  value: IconSizeValue;
  optimizedSizes: number[];
  presetSizes?: number[];
  min?: number;
  max?: number;
  help?: string;
  isSelected?: boolean;
  autoOpen?: boolean;
  onSelect?: () => void;
  onAutoOpenHandled?: () => void;
  onChange: (next: IconSizeValue) => void;
}

export function IconSizeFieldButton({
  label,
  value,
  optimizedSizes,
  presetSizes,
  min = 12,
  max = 112,
  help,
  isSelected,
  autoOpen,
  onSelect,
  onAutoOpenHandled,
  onChange,
}: IconSizeFieldButtonProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (isSelected && cardRef.current) {
      cardRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [isSelected]);

  useEffect(() => {
    if (autoOpen) {
      setDialogOpen(true);
      onAutoOpenHandled?.();
    }
  }, [autoOpen, onAutoOpenHandled]);

  const normalized = normalizeIconSize(value, 'auto', min, max);

  return (
    <div
      ref={cardRef}
      className={`font-field-card ${isSelected ? 'selected' : ''}`}
      onClick={() => onSelect?.()}
    >
      <div className="font-field-meta">
        <div className="font-field-label">{label}</div>
        <div className="font-field-summary">{formatIconSizeSummary(normalized, optimizedSizes, min, max)}</div>
        {help && <span className="hint">{help}</span>}
      </div>
      <button
        type="button"
        className="btn btn-sm"
        onClick={(e) => {
          e.stopPropagation();
          onSelect?.();
          setDialogOpen(true);
        }}
      >
        <Maximize2 size={13} /> Size
      </button>

      <IconSizePickerDialog
        open={dialogOpen}
        label={label}
        value={normalized}
        optimizedSizes={optimizedSizes}
        presetSizes={presetSizes}
        min={min}
        max={max}
        onApply={onChange}
        onClose={() => setDialogOpen(false)}
      />
    </div>
  );
}
