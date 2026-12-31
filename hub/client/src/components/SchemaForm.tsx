import { useId, useRef, useState } from 'react';
import { Eye, EyeOff, Trash2, Upload } from 'lucide-react';
import { normalizeFontConfig, normalizeIconSize } from '../../../shared/fonts';
import type {
  ConfigField,
  FontConfig,
  HaSensorListRow,
  IconSizeValue,
  PluginRecentPlaceDto,
} from '../../../shared/types';
import { api } from '../api';
import { FontFieldButton } from './FontPickerDialog';
import { HaEntityListEditor } from './HaEntityPicker';
import { IconSizeFieldButton } from './IconSizePickerDialog';
import { SearchableLookupField } from './SearchableLookupField';

interface SchemaFormProps {
  schema: ConfigField[];
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  globalDefaults?: Record<string, unknown>;
  pluginId?: string;
  recentPlacesByField?: Record<string, PluginRecentPlaceDto[]>;
  onRecentPlacesChange?: (fieldKey: string, items: PluginRecentPlaceDto[]) => void;
  companionSchema?: ConfigField[];
  lookupContext?: Record<string, unknown>;
  selectedFieldKey?: string | null;
  openFontDialogKey?: string | null;
  onSelectField?: (key: string) => void;
  onFontDialogHandled?: () => void;
  notify?: (msg: string, isError?: boolean) => void;
}

function ImageFieldInput({
  field,
  value,
  onUpdate,
  notify,
}: {
  field: ConfigField;
  value: Record<string, unknown>;
  onUpdate: (patch: Record<string, unknown>) => void;
  notify?: (msg: string, isError?: boolean) => void;
}) {
  const uid = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);

  const imageId = typeof value[field.key] === 'string' ? String(value[field.key]).trim() : '';
  const fileName = typeof value.imageFileName === 'string' ? value.imageFileName : '';

  const handleFile = async (file: File) => {
    setUploading(true);
    try {
      const uploaded = await api.uploadImage(file);
      onUpdate({
        [field.key]: uploaded.imageId,
        imageMimeType: uploaded.mimeType,
        imageFileName: uploaded.fileName,
      });
      notify?.(`Uploaded "${uploaded.fileName}"`);
    } catch (err) {
      notify?.(err instanceof Error ? err.message : String(err), true);
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="field">
      <label htmlFor={uid}>
        {field.label}
        {field.type === 'image' && field.required ? ' *' : ''}
      </label>
      <div
        className={`upload-dropzone ${dragging ? 'dragging' : ''}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void handleFile(f);
        }}
      >
        <input
          ref={fileRef}
          id={uid}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/svg+xml,image/webp"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) void handleFile(f);
            e.target.value = '';
          }}
        />
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', minWidth: 0 }}>
          {imageId && (
            <img
              src={`./api/uploads/${encodeURIComponent(imageId)}`}
              alt={fileName || 'Uploaded'}
              style={{ width: 38, height: 38, objectFit: 'contain', borderRadius: 4, border: '1px solid var(--border)', background: '#fff' }}
            />
          )}
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: '0.82rem', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {imageId ? fileName || imageId.slice(0, 12) : 'Drop image or click Upload'}
            </div>
            <div className="hint">PNG, JPEG, GIF, SVG</div>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '0.35rem' }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={uploading}
            onClick={() => fileRef.current?.click()}
          >
            <Upload size={13} /> {uploading ? 'Uploading…' : imageId ? 'Replace' : 'Upload'}
          </button>
          {imageId && (
            <button
              type="button"
              className="btn btn-sm"
              title="Clear image"
              onClick={() => onUpdate({ [field.key]: '', imageFileName: '', imageMimeType: '' })}
            >
              <Trash2 size={13} />
            </button>
          )}
        </div>
      </div>
      {field.help && <span className="hint">{field.help}</span>}
    </div>
  );
}

export function SchemaForm({
  schema,
  value,
  onChange,
  globalDefaults,
  pluginId,
  recentPlacesByField,
  onRecentPlacesChange,
  companionSchema,
  lookupContext,
  selectedFieldKey,
  openFontDialogKey,
  onSelectField,
  onFontDialogHandled,
  notify,
}: SchemaFormProps) {
  const uid = useId();
  const [revealedSecrets, setRevealedSecrets] = useState<Record<string, boolean>>({});

  const updateKey = (key: string, val: unknown) => {
    onChange({ ...value, [key]: val });
  };

  return (
    <div className="form-grid">
      {schema.map((field) => {
        if (field.visibleWhen) {
          const depField = schema.find((f) => f.key === field.visibleWhen!.key);
          const depVal =
            value[field.visibleWhen.key] !== undefined
              ? value[field.visibleWhen.key]
              : depField?.default;
          if (!field.visibleWhen.values.includes(depVal as string | number | boolean)) {
            return null;
          }
        }
        const inputId = `${uid}-${field.key}`;
        const helpId = field.help ? `${inputId}-help` : undefined;
        const rawVal = value[field.key] ?? field.default;

        if (field.type === 'font') {
          const fontVal: FontConfig = normalizeFontConfig(value[field.key], field.default);
          return (
            <FontFieldButton
              key={field.key}
              fieldKey={field.key}
              label={field.label}
              value={fontVal}
              help={field.help}
              isSelected={selectedFieldKey === field.key}
              autoOpen={openFontDialogKey === field.key}
              onSelect={() => onSelectField?.(field.key)}
              onAutoOpenHandled={onFontDialogHandled}
              onChange={(nextFont) => updateKey(field.key, nextFont)}
            />
          );
        }

        if (field.type === 'iconSize') {
          const min = field.min ?? 12;
          const max = field.max ?? 112;
          const iconVal: IconSizeValue = normalizeIconSize(value[field.key], field.default, min, max);
          return (
            <IconSizeFieldButton
              key={field.key}
              fieldKey={field.key}
              label={field.label}
              value={iconVal}
              optimizedSizes={field.optimizedSizes}
              presetSizes={field.presetSizes}
              min={min}
              max={max}
              help={field.help}
              isSelected={selectedFieldKey === field.key}
              autoOpen={openFontDialogKey === field.key}
              onSelect={() => onSelectField?.(field.key)}
              onAutoOpenHandled={onFontDialogHandled}
              onChange={(nextSz) => updateKey(field.key, nextSz)}
            />
          );
        }

        if (field.type === 'image') {
          return (
            <ImageFieldInput
              key={field.key}
              field={field}
              value={value}
              onUpdate={(patch) => onChange({ ...value, ...patch })}
              notify={notify}
            />
          );
        }

        if (field.type === 'haEntityList') {
          const rows = Array.isArray(rawVal) ? (rawVal as HaSensorListRow[]) : [];
          return (
            <HaEntityListEditor
              key={field.key}
              label={field.label}
              rows={rows}
              maxItems={field.maxItems}
              help={field.help}
              recentPlaces={recentPlacesByField?.entityId}
              onRecentPlacesChange={
                onRecentPlacesChange ? (items) => onRecentPlacesChange('entityId', items) : undefined
              }
              onChange={(nextRows) => updateKey(field.key, nextRows)}
            />
          );
        }

        if (field.type === 'boolean') {
          return (
            <div className="field" key={field.key}>
              <div className="checkbox-row">
                <input
                  id={inputId}
                  name={field.key}
                  type="checkbox"
                  checked={Boolean(rawVal)}
                  aria-describedby={helpId}
                  onChange={(e) => updateKey(field.key, e.target.checked)}
                />
                <label htmlFor={inputId}>{field.label}</label>
              </div>
              {field.help && (
                <span id={helpId} className="hint">
                  {field.help}
                </span>
              )}
            </div>
          );
        }

        if (field.type === 'select') {
          return (
            <div className="field" key={field.key}>
              <label htmlFor={inputId}>{field.label}</label>
              <select
                id={inputId}
                name={field.key}
                value={String(rawVal)}
                aria-describedby={helpId}
                onChange={(e) => updateKey(field.key, e.target.value)}
              >
                {field.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
              {field.help && (
                <span id={helpId} className="hint">
                  {field.help}
                </span>
              )}
            </div>
          );
        }

        if (field.type === 'number') {
          return (
            <div className="field" key={field.key}>
              <label htmlFor={inputId}>{field.label}</label>
              <input
                id={inputId}
                name={field.key}
                type="number"
                value={Number(rawVal)}
                min={field.min}
                max={field.max}
                step={field.step ?? 1}
                aria-describedby={helpId}
                onChange={(e) => updateKey(field.key, Number(e.target.value))}
              />
              {field.help && (
                <span id={helpId} className="hint">
                  {field.help}
                </span>
              )}
            </div>
          );
        }

        if (field.type === 'date') {
          return (
            <div className="field" key={field.key}>
              <label htmlFor={inputId}>
                {field.label}
                {field.required ? ' *' : ''}
              </label>
              <input
                id={inputId}
                name={field.key}
                type="date"
                value={String(rawVal ?? '')}
                required={field.required}
                aria-describedby={helpId}
                onChange={(e) => updateKey(field.key, e.target.value)}
              />
              {field.help && (
                <span id={helpId} className="hint">
                  {field.help}
                </span>
              )}
            </div>
          );
        }

        const isSecret = field.type === 'string' && Boolean(field.secret);
        const isRevealed = Boolean(revealedSecrets[field.key]);
        const globalHintVal = isSecret ? undefined : globalDefaults?.[field.key];
        const placeholder =
          globalHintVal !== undefined && globalHintVal !== ''
            ? `Global: ${String(globalHintVal)}`
            : field.placeholder;

        if (!isSecret && field.lookup && pluginId) {
          const autoFillKey = field.lookup.autoFillFieldKey;
          return (
            <div className="field" key={field.key}>
              <label htmlFor={inputId}>
                {field.label}
                {field.required ? ' *' : ''}
              </label>
              <SearchableLookupField
                id={inputId}
                name={field.key}
                pluginId={pluginId}
                fieldKey={field.key}
                value={String(rawVal ?? '')}
                lookup={field.lookup}
                placeholder={field.placeholder}
                globalDefault={
                  typeof globalHintVal === 'string' ? globalHintVal : undefined
                }
                required={field.required}
                ariaDescribedBy={helpId}
                recentPlaces={recentPlacesByField?.[field.key]}
                onRecentPlacesChange={
                  onRecentPlacesChange
                    ? (items) => onRecentPlacesChange(field.key, items)
                    : undefined
                }
                lookupContext={lookupContext}
                extraParams={field.lookup.params}
                onChange={(nextVal, selectedItem) => {
                  const patch: Record<string, unknown> = { [field.key]: nextVal };
                  if (
                    autoFillKey &&
                    selectedItem?.label &&
                    selectedItem.label !== nextVal &&
                    companionSchema?.some((f) => f.key === autoFillKey) &&
                    !String(value[autoFillKey] ?? '').trim()
                  ) {
                    patch[autoFillKey] = selectedItem.label;
                  }
                  onChange({ ...value, ...patch });
                }}
              />
              {field.help && (
                <span id={helpId} className="hint">
                  {field.help}
                </span>
              )}
            </div>
          );
        }

        return (
          <div className="field" key={field.key}>
            <label htmlFor={inputId}>
              {field.label}
              {field.required ? ' *' : ''}
            </label>
            {isSecret ? (
              <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center' }}>
                <input
                  id={inputId}
                  name={field.key}
                  type={isRevealed ? 'text' : 'password'}
                  value={String(rawVal ?? '')}
                  placeholder={placeholder}
                  required={field.required}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  style={{ flex: 1, minWidth: 0 }}
                  aria-describedby={helpId}
                  onChange={(e) => updateKey(field.key, e.target.value)}
                />
                <button
                  type="button"
                  className="btn btn-sm"
                  aria-label={isRevealed ? `Hide ${field.label}` : `Show ${field.label}`}
                  title={isRevealed ? 'Hide value' : 'Show value'}
                  onClick={() =>
                    setRevealedSecrets((prev) => ({ ...prev, [field.key]: !prev[field.key] }))
                  }
                >
                  {isRevealed ? <EyeOff size={14} /> : <Eye size={14} />}
                </button>
              </div>
            ) : (
              <input
                id={inputId}
                name={field.key}
                type="text"
                value={String(rawVal ?? '')}
                placeholder={placeholder}
                required={field.required}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                aria-describedby={helpId}
                onChange={(e) => updateKey(field.key, e.target.value)}
              />
            )}
            {field.help && (
              <span id={helpId} className="hint">
                {field.help}
              </span>
            )}
          </div>
        );
      })}
    </div>
  );
}
