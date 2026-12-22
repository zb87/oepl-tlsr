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
          rows.map((row, idx) => (
            <div className="ha-list-row" key={idx}>
              <div className="ha-list-row-top">
                <HaEntityPicker
                  value={row.entityId}
                  onChange={(entityId) => updateRow(idx, { entityId })}
                  placeholder="sensor.entity_id"
                  recentPlaces={recentPlaces}
                  onRecentPlacesChange={onRecentPlacesChange}
                />
                <div style={{ display: 'flex', gap: '0.25rem', flexShrink: 0 }}>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={idx === 0}
                    onClick={() => moveRow(idx, -1)}
                    title="Move up"
                  >
                    <ArrowUp size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={idx === rows.length - 1}
                    onClick={() => moveRow(idx, 1)}
                    title="Move down"
                  >
                    <ArrowDown size={12} />
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    onClick={() => onChange(rows.filter((_, i) => i !== idx))}
                    title="Remove row"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
              <div className="ha-list-row-meta">
                <input
                  type="text"
                  value={row.label ?? ''}
                  placeholder="Label (optional)"
                  onChange={(e) => updateRow(idx, { label: e.target.value })}
                />
                <select
                  value={row.decimals ?? 'auto'}
                  onChange={(e) =>
                    updateRow(idx, { decimals: e.target.value as HaSensorListRow['decimals'] })
                  }
                  title="Decimals"
                >
                  <option value="auto">Auto</option>
                  <option value="0">0 dec</option>
                  <option value="1">1 dec</option>
                  <option value="2">2 dec</option>
                </select>
                <input
                  type="text"
                  value={row.highThreshold ?? ''}
                  placeholder="High ≥"
                  title="High alert threshold"
                  onChange={(e) => updateRow(idx, { highThreshold: e.target.value })}
                />
                <input
                  type="text"
                  value={row.lowThreshold ?? ''}
                  placeholder="Low ≤"
                  title="Low alert threshold"
                  onChange={(e) => updateRow(idx, { lowThreshold: e.target.value })}
                />
                <input
                  type="text"
                  value={row.livePushThreshold ?? ''}
                  placeholder="Δ >"
                  title="Live push min change threshold (optional)"
                  onChange={(e) => updateRow(idx, { livePushThreshold: e.target.value })}
                />
              </div>
            </div>
          ))
        )}
      </div>
      {help && <span className="hint">{help}</span>}
    </div>
  );
}
