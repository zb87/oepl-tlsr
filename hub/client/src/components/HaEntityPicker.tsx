import { useId } from 'react';
import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import type { HaSensorListRow, PluginRecentPlaceDto } from '../../../shared/types';
import { SearchableLookupField } from './SearchableLookupField';

interface HaEntityPickerProps {
  id?: string;
  value: string;
  onChange: (entityId: string) => void;
  placeholder?: string;
  domains?: string[];
  required?: boolean;
  ariaDescribedBy?: string;
  recentPlaces?: PluginRecentPlaceDto[];
  onRecentPlacesChange?: (items: PluginRecentPlaceDto[]) => void;
}

export function HaEntityPicker({
  id,
  value,
  onChange,
  placeholder = 'sensor.living_room_temperature',
  domains,
  required,
  ariaDescribedBy,
  recentPlaces,
  onRecentPlacesChange,
}: HaEntityPickerProps) {
  return (
    <SearchableLookupField
      id={id}
      pluginId="home-assistant"
      fieldKey="entityId"
      value={value}
      onChange={(nextEntityId) => onChange(nextEntityId)}
      placeholder={placeholder}
      required={required}
      ariaDescribedBy={ariaDescribedBy}
      recentPlaces={recentPlaces}
      onRecentPlacesChange={onRecentPlacesChange}
      extraParams={domains && domains.length > 0 ? { domains } : undefined}
      lookup={{
        searchPlaceholder: placeholder,
        minQueryLength: 0,
        entityLabel: 'entity',
        limit: 30,
        recordRecents: true,
        allowAnyManualInput: true,
      }}
    />
  );
}

interface HaEntityListEditorProps {
  label: string;
  rows: HaSensorListRow[];
  maxItems?: number;
  help?: string;
  onChange: (next: HaSensorListRow[]) => void;
  recentPlaces?: PluginRecentPlaceDto[];
  onRecentPlacesChange?: (items: PluginRecentPlaceDto[]) => void;
}

export function HaEntityListEditor({
  label,
  rows,
  maxItems = 8,
  help,
  onChange,
  recentPlaces,
  onRecentPlacesChange,
}: HaEntityListEditorProps) {
  const uid = useId();
  const updateRow = (idx: number, patch: Partial<HaSensorListRow>) => {
    const next = [...rows];
    next[idx] = { ...next[idx], ...patch };
    onChange(next);
  };

  const addRow = () => {
    if (rows.length >= maxItems) return;
    onChange([
      ...rows,
      { entityId: '', label: '', unit: '', decimals: 'auto', highThreshold: '', lowThreshold: '', livePushThreshold: '' },
    ]);
  };

  const moveRow = (idx: number, delta: number) => {
    const target = idx + delta;
    if (target < 0 || target >= rows.length) return;
    const next = [...rows];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    onChange(next);
  };

  return (
    <div className="field">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
        <label style={{ margin: 0 }}>
          {label} ({rows.length}/{maxItems})
        </label>
        <button
          type="button"
          className="btn btn-sm"
          disabled={rows.length >= maxItems}
          onClick={addRow}
        >
          <Plus size={12} /> Add Sensor
        </button>
      </div>

      <div className="ha-list-editor">
        {rows.length === 0 ? (
          <div className="hint">No sensors added yet. Click &ldquo;Add Sensor&rdquo;.</div>
        ) : (
          rows.map((row, idx) => {
            const rowId = `${uid}-row-${idx}`;
            return (
              <div className="ha-list-row" key={idx}>
                <div className="ha-list-row-header">
                  <label className="sr-only" htmlFor={`${rowId}-label`}>
                    Sensor {idx + 1} label
                  </label>
                  <input
                    id={`${rowId}-label`}
                    className="ha-list-label-input"
                    type="text"
                    value={row.label ?? ''}
                    placeholder="Label (optional)"
                    onChange={(e) => updateRow(idx, { label: e.target.value })}
                  />
                  <div className="ha-list-row-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === 0}
                      onClick={() => moveRow(idx, -1)}
                      title="Move up"
                      aria-label={`Move sensor ${idx + 1} up`}
                    >
                      <ArrowUp size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={idx === rows.length - 1}
                      onClick={() => moveRow(idx, 1)}
                      title="Move down"
                      aria-label={`Move sensor ${idx + 1} down`}
                    >
                      <ArrowDown size={12} />
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                      title="Remove row"
                      aria-label={`Remove sensor ${idx + 1}`}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
                <div className="ha-list-row-entity">
                  <label className="sr-only" htmlFor={`${rowId}-entity`}>
                    Sensor {idx + 1} entity ID
                  </label>
                  <HaEntityPicker
                    id={`${rowId}-entity`}
                    value={row.entityId}
                    onChange={(entityId) => updateRow(idx, { entityId })}
                    placeholder="sensor.entity_id"
                    recentPlaces={recentPlaces}
                    onRecentPlacesChange={onRecentPlacesChange}
                  />
                </div>
                <div className="ha-list-row-pair">
                  <div className="ha-list-sub-field">
                    <label htmlFor={`${rowId}-dec`}>Decimals</label>
                    <select
                      id={`${rowId}-dec`}
                      value={row.decimals ?? 'auto'}
                      onChange={(e) =>
                        updateRow(idx, { decimals: e.target.value as HaSensorListRow['decimals'] })
                      }
                    >
                      <option value="auto">Auto</option>
                      <option value="0">0 dec</option>
                      <option value="1">1 dec</option>
                      <option value="2">2 dec</option>
                    </select>
                  </div>
                  <div className="ha-list-sub-field">
                    <label htmlFor={`${rowId}-sig`}>Significant Change</label>
                    <input
                      id={`${rowId}-sig`}
                      type="text"
                      inputMode="decimal"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={row.livePushThreshold ?? ''}
                      placeholder="Δ > (any)"
                      title="Minimum displayed value change required to trigger Live Auto-Push (blank = any displayed change)"
                      onChange={(e) => updateRow(idx, { livePushThreshold: e.target.value })}
                    />
                  </div>
                </div>
                <div className="ha-list-row-pair">
                  <div className="ha-list-sub-field">
                    <label htmlFor={`${rowId}-low`}>Low Threshold</label>
                    <input
                      id={`${rowId}-low`}
                      type="text"
                      inputMode="decimal"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={row.lowThreshold ?? ''}
                      placeholder="≤ (optional)"
                      title="Low alert threshold (highlight when value ≤ threshold)"
                      onChange={(e) => updateRow(idx, { lowThreshold: e.target.value })}
                    />
                  </div>
                  <div className="ha-list-sub-field">
                    <label htmlFor={`${rowId}-high`}>High Threshold</label>
                    <input
                      id={`${rowId}-high`}
                      type="text"
                      inputMode="decimal"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      value={row.highThreshold ?? ''}
                      placeholder="≥ (optional)"
                      title="High alert threshold (highlight when value ≥ threshold)"
                      onChange={(e) => updateRow(idx, { highThreshold: e.target.value })}
                    />
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
      {help && <span className="hint">{help}</span>}
    </div>
  );
}
