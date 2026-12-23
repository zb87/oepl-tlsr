import { useEffect, useId, useRef, useState } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Type,
} from 'lucide-react';
import {
  FONT_COLOR_OPTIONS,
  FONT_SIZE_PRESETS,
  TEXT_OVERFLOW_OPTIONS,
  formatFontSummary,
  normalizeFontConfig,
} from '../../../shared/fonts';
import type {
  FontColorOption,
  FontConfig,
  TextAlignOption,
  TextOverflowMode,
  TextVerticalAlignOption,
  TextWidthMode,
} from '../../../shared/types';

interface FontPickerDialogProps {
  open: boolean;
  label: string;
  value: FontConfig;
  onApply: (next: FontConfig) => void;
  onClose: () => void;
}

export function FontPickerDialog({
  open,
  label,
  value,
  onApply,
  onClose,
}: FontPickerDialogProps) {
  const uid = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState<FontConfig>(() => normalizeFontConfig(value));
  const [sizeText, setSizeText] = useState<string>(() =>
    value?.size === 'auto' || value?.size === undefined ? '' : String(value.size)
  );
  const [lineHeightText, setLineHeightText] = useState<string>(() =>
    value?.lineHeight === 'auto' || value?.lineHeight === undefined ? '' : String(value.lineHeight)
  );
  const [fixedWidthText, setFixedWidthText] = useState<string>(() =>
    String(value?.fixedWidth ?? 48)
  );

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open) {
      const norm = normalizeFontConfig(value);
      setDraft(norm);
      setSizeText(norm.size === 'auto' ? '' : String(norm.size));
      setLineHeightText(norm.lineHeight === 'auto' || norm.lineHeight === undefined ? '' : String(norm.lineHeight));
      setFixedWidthText(String(norm.fixedWidth ?? 48));
      if (!dlg.open) dlg.showModal();
    } else if (dlg.open) {
      dlg.close('closed');
    }
  }, [open, value]);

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
    if (!Number.isFinite(n) || n < 8 || n > 72) return { valid: false, value: null };
    return { valid: true, value: n };
  })();

  const parsedLineHeight = (() => {
    const trimmed = lineHeightText.trim();
    if (!trimmed) return { valid: true, value: 'auto' as const };
    if (!/^\d+$/.test(trimmed)) return { valid: false, value: null };
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 8 || n > 120) return { valid: false, value: null };
    return { valid: true, value: n };
  })();

  const parsedFixedWidth = (() => {
    const trimmed = fixedWidthText.trim();
    if (!/^\d+$/.test(trimmed)) return { valid: false, value: null };
    const n = Number(trimmed);
    if (!Number.isFinite(n) || n < 12 || n > 800) return { valid: false, value: null };
    return { valid: true, value: n };
  })();

  const sizeError = !parsedSize.valid ? 'Enter a font size between 8 and 72 px.' : null;
  const lineHeightError = !parsedLineHeight.valid ? 'Enter a line height between 8 and 120 px.' : null;
  const fixedWidthError =
    draft.widthMode === 'fixed' && !parsedFixedWidth.valid
      ? 'Enter a width between 12 and 800 px.'
      : null;
  const hasErrors = Boolean(sizeError || lineHeightError || fixedWidthError);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (hasErrors) return;
    onApply(
      normalizeFontConfig({
        ...draft,
        size: parsedSize.valid && parsedSize.value !== null ? parsedSize.value : 'auto',
        lineHeight:
          parsedLineHeight.valid && parsedLineHeight.value !== null
            ? parsedLineHeight.value
            : 'auto',
        ...(draft.widthMode === 'fixed' && parsedFixedWidth.valid && parsedFixedWidth.value !== null
          ? { fixedWidth: parsedFixedWidth.value }
          : {}),
      })
    );
    onClose();
  };

  return (
    <dialog ref={dialogRef} aria-labelledby={`${uid}-title`}>
      <div className="dialog-head">
        <h1 id={`${uid}-title`}>
          <Type size={17} style={{ verticalAlign: '-3px', marginRight: 6 }} />
          Font Settings — {label}
        </h1>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>

      <form onSubmit={handleSubmit}>
        <div className="dialog-body form-grid">
          <div className="field">
            <label>Font Size (px)</label>
            <div className="filter-bar" style={{ marginBottom: 6 }}>
              <button
                type="button"
                className={`chip ${draft.size === 'auto' && sizeText.trim() === '' ? 'active' : ''}`}
                onClick={() => {
                  setSizeText('');
                  setDraft({ ...draft, size: 'auto' });
                }}
              >
                Auto
              </button>
              {FONT_SIZE_PRESETS.map((sz) => (
                <button
                  key={sz}
                  type="button"
                  className={`chip ${parsedSize.valid && parsedSize.value === sz ? 'active' : ''}`}
                  onClick={() => {
                    setSizeText(String(sz));
                    setDraft((prev) => ({
                      ...prev,
                      size: sz,
                    }));
                  }}
                >
                  {sz}px
                </button>
              ))}
            </div>
            <div className="field-row">
              <div className="field">
                <label htmlFor={`${uid}-custom-sz`} className="hint">
                  Custom Size (8–72 px)
                </label>
                <input
                  id={`${uid}-custom-sz`}
                  type="text"
                  inputMode="numeric"
                  className={sizeError ? 'input-invalid' : undefined}
                  placeholder="Auto (8–72)"
                  value={sizeText}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setSizeText(raw);
                    const trimmed = raw.trim();
                    if (!trimmed) {
                      setDraft((prev) => ({ ...prev, size: 'auto' }));
                    } else if (/^\d+$/.test(trimmed)) {
                      const n = Number(trimmed);
                      if (n >= 8 && n <= 72) {
                        setDraft((prev) => ({ ...prev, size: n }));
                      }
                    }
                  }}
                />
                {sizeError && (
                  <span className="field-warning" role="alert">
                    {sizeError}
                  </span>
                )}
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <div className="checkbox-row" style={{ paddingBottom: 4 }}>
                  <input
                    id={`${uid}-bold`}
                    type="checkbox"
                    checked={draft.bold}
                    onChange={(e) => setDraft({ ...draft, bold: e.target.checked })}
                  />
                  <label htmlFor={`${uid}-bold`}>Bold Style</label>
                </div>
              </div>
            </div>
          </div>

          <div className="field">
            <label>Font Color</label>
            <div className="filter-bar">
              {FONT_COLOR_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`chip font-color-chip ${draft.color === opt.value ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, color: opt.value as FontColorOption })}
                >
                  <span className={`font-swatch ${opt.value}`} aria-hidden="true" />
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label>Horizontal Alignment</label>
              <div className="filter-bar">
                {(
                  [
                    ['left', 'Left', AlignLeft],
                    ['center', 'Center', AlignCenter],
                    ['right', 'Right', AlignRight],
                  ] as const
                ).map(([al, lbl, Icon]) => (
                  <button
                    key={al}
                    type="button"
                    className={`chip ${draft.align === al ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, align: al as TextAlignOption })}
                  >
                    <Icon size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                    {lbl}
                  </button>
                ))}
              </div>
            </div>

            <div className="field">
              <label>Vertical Alignment</label>
              <div className="filter-bar">
                {(
                  [
                    ['top', 'Top', AlignVerticalJustifyStart],
                    ['center', 'Center', AlignVerticalJustifyCenter],
                    ['bottom', 'Bottom', AlignVerticalJustifyEnd],
                  ] as const
                ).map(([va, lbl, Icon]) => (
                  <button
                    key={va}
                    type="button"
                    className={`chip ${(draft.verticalAlign ?? 'center') === va ? 'active' : ''}`}
                    onClick={() => setDraft({ ...draft, verticalAlign: va as TextVerticalAlignOption })}
                  >
                    <Icon size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="field-row">
            <div className="field">
              <label htmlFor={`${uid}-lh`}>Line Height (px)</label>
              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                <button
                  type="button"
                  className={`chip ${draft.lineHeight === 'auto' && lineHeightText.trim() === '' ? 'active' : ''}`}
                  onClick={() => {
                    setLineHeightText('');
                    setDraft({ ...draft, lineHeight: 'auto' });
                  }}
                >
                  Auto
                </button>
                <input
                  id={`${uid}-lh`}
                  type="text"
                  inputMode="numeric"
                  className={lineHeightError ? 'input-invalid' : undefined}
                  placeholder="Auto (8–120 px)"
                  style={{ flex: 1, minWidth: 0 }}
                  value={lineHeightText}
                  onChange={(e) => {
                    const raw = e.target.value;
                    setLineHeightText(raw);
                    const trimmed = raw.trim();
                    if (!trimmed) {
                      setDraft((prev) => ({ ...prev, lineHeight: 'auto' }));
                    } else if (/^\d+$/.test(trimmed)) {
                      const n = Number(trimmed);
                      if (n >= 8 && n <= 120) {
                        setDraft((prev) => ({ ...prev, lineHeight: n }));
                      }
                    }
                  }}
                />
              </div>
              {lineHeightError && (
                <span className="field-warning" role="alert">
                  {lineHeightError}
                </span>
              )}
            </div>

            <div className="field">
              <label>Text Area Width</label>
              <div className="filter-bar">
                <button
                  type="button"
                  className={`chip ${draft.widthMode === 'auto' ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, widthMode: 'auto' as TextWidthMode, fixedWidth: undefined })}
                >
                  Auto
                </button>
                <button
                  type="button"
                  className={`chip ${draft.widthMode === 'fixed' ? 'active' : ''}`}
                  onClick={() => {
                    const nextW = draft.fixedWidth ?? 48;
                    setFixedWidthText(String(nextW));
                    setDraft({ ...draft, widthMode: 'fixed' as TextWidthMode, fixedWidth: nextW });
                  }}
                >
                  Fixed (px)
                </button>
              </div>
            </div>
          </div>

          {draft.widthMode === 'fixed' && (
            <div className="field">
              <label htmlFor={`${uid}-fixed-w`}>Fixed Width (12–800 px)</label>
              <input
                id={`${uid}-fixed-w`}
                type="text"
                inputMode="numeric"
                className={fixedWidthError ? 'input-invalid' : undefined}
                value={fixedWidthText}
                onChange={(e) => {
                  const raw = e.target.value;
                  setFixedWidthText(raw);
                  const trimmed = raw.trim();
                  if (/^\d+$/.test(trimmed)) {
                    const n = Number(trimmed);
                    if (n >= 12 && n <= 800) {
                      setDraft((prev) => ({ ...prev, fixedWidth: n }));
                    }
                  }
                }}
              />
              {fixedWidthError && (
                <span className="field-warning" role="alert">
                  {fixedWidthError}
                </span>
              )}
              <span className="hint">Locks column/box width in pixels for predictable horizontal alignment.</span>
            </div>
          )}

          <div className="field">
            <label>Overflow</label>
            <div className="filter-bar">
              {TEXT_OVERFLOW_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  className={`chip ${(draft.overflow ?? 'truncate') === opt.value ? 'active' : ''}`}
                  onClick={() => setDraft({ ...draft, overflow: opt.value as TextOverflowMode })}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <span className="hint">
              Ellipsis truncates with …; Squeeze tightens letter spacing first then shrinks if needed; Shrink Size steps down font size to fit.
            </span>
          </div>
        </div>

        <div className="dialog-foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={hasErrors}>
            Apply Font
          </button>
        </div>
      </form>
    </dialog>
  );
}

interface FontFieldButtonProps {
  fieldKey: string;
  label: string;
  value: FontConfig;
  help?: string;
  isSelected?: boolean;
  autoOpen?: boolean;
  onSelect?: () => void;
  onAutoOpenHandled?: () => void;
  onChange: (next: FontConfig) => void;
}

export function FontFieldButton({
  label,
  value,
  help,
  isSelected,
  autoOpen,
  onSelect,
  onAutoOpenHandled,
  onChange,
}: FontFieldButtonProps) {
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

  const normalized = normalizeFontConfig(value);

  return (
    <div
      ref={cardRef}
      className={`font-field-card ${isSelected ? 'selected' : ''}`}
      onClick={() => onSelect?.()}
    >
      <div className="font-field-meta">
        <div className="font-field-label">{label}</div>
        <div className="font-field-summary">{formatFontSummary(normalized)}</div>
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
        <Type size={13} /> Edit
      </button>

      <FontPickerDialog
        open={dialogOpen}
        label={label}
        value={normalized}
        onApply={onChange}
        onClose={() => setDialogOpen(false)}
      />
    </div>
  );
}
