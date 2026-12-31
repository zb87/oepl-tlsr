import { useId, useRef, useState } from 'react';
import { Copy, Pencil, Plus, Trash2, Wifi, XCircle, Zap } from 'lucide-react';
import type {
  TagWithBindingDto,
  TriggerDto,
  TriggerHaCondition,
  TriggerHaOperator,
  TriggerHaRule,
} from '../../../shared/types';
import { api } from '../api';
import { HaEntityPicker } from './HaEntityPicker';

interface TriggersViewProps {
  triggers: TriggerDto[];
  tags: TagWithBindingDto[];
  onRefresh: () => void;
  notify: (msg: string, isError?: boolean) => void;
}

const DEFAULT_HA_RULE: TriggerHaRule = {
  enabled: false,
  match: 'all',
  conditions: [{ entityId: '', operator: 'eq', value: 'on' }],
  forSeconds: 0,
  clearForSeconds: 0,
};

const OP_LABELS: Record<TriggerHaOperator, string> = {
  eq: 'equals (==)',
  neq: 'not equals (!=)',
  gt: 'greater (>)',
  gte: 'at least (>=)',
  lt: 'less (<)',
  lte: 'at most (<=)',
  contains: 'contains',
  in: 'in list (a,b,c)',
};

function formatDuration(sec: number): string {
  if (sec <= 0) return 'No timeout (manual clear)';
  if (sec < 60) return `${sec}s`;
  if (sec % 60 === 0) return `${sec / 60} min`;
  return `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function summarizeHaRule(rule: TriggerHaRule | null): string {
  if (!rule || !rule.enabled || rule.conditions.length === 0) return '';
  const joiner = rule.match === 'any' ? ' OR ' : ' AND ';
  const parts = rule.conditions.map((c) => {
    const tgt = c.attribute ? `${c.entityId}.${c.attribute}` : c.entityId;
    return `${tgt} ${c.operator} ${c.value}`;
  });
  const hold = rule.forSeconds ? ` · for ${rule.forSeconds}s` : '';
  const clear = rule.clearForSeconds ? ` · clear ${rule.clearForSeconds}s` : '';
  return `${parts.join(joiner)}${hold}${clear}`;
}

export function TriggersView({
  triggers,
  tags,
  onRefresh,
  notify,
}: TriggersViewProps) {
  const uid = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState<TriggerDto | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [customId, setCustomId] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<number>(10);
  const [maxActiveSec, setMaxActiveSec] = useState<number>(900);
  const [haRule, setHaRule] = useState<TriggerHaRule>({ ...DEFAULT_HA_RULE });

  const origin =
    typeof window !== 'undefined'
      ? window.location.origin + window.location.pathname.replace(/\/+$/, '')
      : 'http://localhost:18640';

  const openCreate = () => {
    setEditing(null);
    setName('');
    setCustomId('');
    setDescription('');
    setPriority(10);
    setMaxActiveSec(900);
    setHaRule({
      enabled: false,
      match: 'all',
      conditions: [{ entityId: '', operator: 'eq', value: 'on' }],
      forSeconds: 0,
      clearForSeconds: 0,
    });
    dialogRef.current?.showModal();
  };

  const openEdit = (item: TriggerDto) => {
    setEditing(item);
    setName(item.name);
    setCustomId(item.id);
    setDescription(item.description);
    setPriority(item.priority);
    setMaxActiveSec(item.maxActiveSec);
    setHaRule(
      item.haRule
        ? {
            enabled: item.haRule.enabled,
            match: item.haRule.match,
            conditions:
              item.haRule.conditions.length > 0
                ? item.haRule.conditions.map((c) => ({ ...c }))
                : [{ entityId: '', operator: 'eq', value: 'on' }],
            forSeconds: item.haRule.forSeconds ?? 0,
            clearForSeconds: item.haRule.clearForSeconds ?? 0,
          }
        : {
            enabled: false,
            match: 'all',
            conditions: [{ entityId: '', operator: 'eq', value: 'on' }],
            forSeconds: 0,
            clearForSeconds: 0,
          }
    );
    dialogRef.current?.showModal();
  };

  const updateCond = (idx: number, patch: Partial<TriggerHaCondition>) => {
    setHaRule((prev) => {
      const next = [...prev.conditions];
      next[idx] = { ...next[idx], ...patch };
      return { ...prev, conditions: next };
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusyId(editing?.id ?? '__new__');
    const cleanConditions = haRule.conditions.filter((c) => c.entityId.trim() !== '');
    const rulePayload: TriggerHaRule | null =
      haRule.enabled || cleanConditions.length > 0
        ? {
            enabled: haRule.enabled,
            match: haRule.match,
            conditions: cleanConditions,
            forSeconds: Math.max(0, Math.round(Number(haRule.forSeconds) || 0)),
            clearForSeconds: Math.max(0, Math.round(Number(haRule.clearForSeconds) || 0)),
          }
        : null;
    try {
      if (editing) {
        await api.updateTrigger(editing.id, {
          name: name.trim(),
          description: description.trim(),
          priority,
          maxActiveSec,
          haRule: rulePayload,
        });
        notify(`Updated trigger "${name.trim()}"`);
      } else {
        await api.createTrigger({
          id: customId.trim() || undefined,
          name: name.trim(),
          description: description.trim(),
          priority,
          maxActiveSec,
          haRule: rulePayload,
        });
        notify(`Created trigger "${name.trim()}"`);
      }
      dialogRef.current?.close('saved');
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleFire = async (item: TriggerDto) => {
    setBusyId(item.id);
    try {
      const res = await api.fireTrigger(item.id, {
        source: 'manual',
        reason: 'One-click trigger from UI',
        force: true,
      });
      notify(`${item.name}: ${res.runResult.summary || 'Activated'}`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleClear = async (item: TriggerDto) => {
    setBusyId(item.id);
    try {
      await api.clearTrigger(item.id);
      notify(`Cleared trigger "${item.name}"`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (item: TriggerDto) => {
    if (!window.confirm(`Delete trigger "${item.name}"? Displays subscribed to it will unsubscribe.`)) {
      return;
    }
    setBusyId(item.id);
    try {
      await api.deleteTrigger(item.id);
      notify(`Deleted trigger "${item.name}"`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyId(null);
    }
  };

  const copyCmd = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      notify(`Copied ${label} command`);
    } catch {
      notify('Clipboard unavailable', true);
    }
  };

  const tagMap = new Map(tags.map((t) => [t.mac, t]));

  return (
    <div>
      <div className="section-header">
        <div>
          <h2 className="section-title">Triggers ({triggers.length})</h2>
          <p className="section-subtitle">
            Define named Triggers driven by REST webhooks, manual activation, or Home Assistant conditions. Each Display layers only the fields it chooses to override (layout, schedule, LUT, check-in interval, live push) by priority.
          </p>
        </div>
        <button type="button" className="btn btn-primary" onClick={openCreate}>
          <Plus size={15} /> New Trigger
        </button>
      </div>

      {triggers.length === 0 ? (
        <div className="card">
          <div className="epd-placeholder">
            No triggers defined yet. Click &ldquo;New Trigger&rdquo; to create one (e.g., Someone Home for fast check-in, or Doorbell Alert for an instant layout override), then assign layered overrides inside each Display&apos;s Settings.
          </div>
        </div>
      ) : (
        <div className="cards-grid">
          {triggers.map((item) => {
            const triggerCurl = `curl -X POST ${origin}/api/triggers/${item.id}/trigger -H 'Content-Type: application/json' -d '{"reason":"Triggered externally"}'`;
            const clearCurl = `curl -X DELETE ${origin}/api/triggers/${item.id}/trigger`;
            const haSummary = summarizeHaRule(item.haRule);

            return (
              <article className={`card ${item.active ? 'interrupted' : ''}`} key={item.id}>
                <div className="card-head">
                  <div>
                    <h3 className="card-title">{item.name}</h3>
                    <div className="mono">
                      id: {item.id} · Priority: {item.priority} · Max active: {formatDuration(item.maxActiveSec)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {item.haRule?.enabled && (
                      <span
                        className={`badge ${item.haRuleMatched ? 'ok' : ''}`}
                        title={haSummary || 'HA Auto-Trigger Rule'}
                      >
                        <Wifi size={11} /> HA Rule{item.haRuleMatched ? ' ✓' : ''}
                      </span>
                    )}
                    {item.active ? (
                      <span className="badge err">
                        <Zap size={11} /> Active ({item.source})
                      </span>
                    ) : (
                      <span className="badge">Idle</span>
                    )}
                  </div>
                </div>

                {item.description && <p className="section-subtitle">{item.description}</p>}

                {haSummary && (
                  <div className="mono" style={{ fontSize: '0.74rem', opacity: 0.9 }}>
                    HA: {haSummary}
                  </div>
                )}

                {item.active && (
                  <div className="badge err" style={{ borderRadius: 8, padding: '0.4rem 0.6rem' }}>
                    Activated {item.activatedAt ? new Date(item.activatedAt).toLocaleTimeString() : ''}
                    {item.expiresAt ? ` · Expires ${new Date(item.expiresAt).toLocaleTimeString()}` : ' · No expiry'}
                    {item.reason ? ` · ${item.reason}` : ''}
                  </div>
                )}

                <div>
                  <div className="inspector-section-title" style={{ marginBottom: 4 }}>
                    Subscribed Displays ({item.subscribedTagCount})
                  </div>
                  {item.subscribedTagMacs.length === 0 ? (
                    <div className="hint">No displays subscribed yet (configure in Displays → Settings).</div>
                  ) : (
                    <div className="meta-row">
                      {item.subscribedTagMacs.map((mac) => {
                        const tag = tagMap.get(mac);
                        return (
                          <span key={mac} className="badge accent">
                            {tag?.alias || mac}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="webhook-box">
                  <div className="webhook-row">
                    <span className="mono" style={{ fontSize: '0.73rem', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      POST /api/triggers/{item.id}/trigger
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void copyCmd(triggerCurl, 'Trigger curl')}
                      title="Copy Trigger curl"
                    >
                      <Copy size={12} /> Fire
                    </button>
                  </div>
                  <div className="webhook-row">
                    <span className="mono" style={{ fontSize: '0.73rem', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      DELETE /api/triggers/{item.id}/trigger
                    </span>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void copyCmd(clearCurl, 'Clear curl')}
                      title="Copy Clear curl"
                    >
                      <Copy size={12} /> Clear
                    </button>
                  </div>
                </div>

                <div className="card-actions">
                  {item.active ? (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busyId === item.id}
                      onClick={() => void handleClear(item)}
                    >
                      <XCircle size={13} /> Clear Now
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busyId === item.id}
                      onClick={() => void handleFire(item)}
                    >
                      <Zap size={13} /> Fire Now
                    </button>
                  )}
                  {item.active && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={busyId === item.id}
                      onClick={() => void handleFire(item)}
                      title="Re-trigger and extend timer"
                    >
                      <Zap size={13} /> Re-Fire
                    </button>
                  )}
                  <button type="button" className="btn btn-sm" onClick={() => openEdit(item)}>
                    <Pencil size={13} /> Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busyId === item.id}
                    onClick={() => void handleDelete(item)}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <dialog ref={dialogRef} className="wide" aria-labelledby={`${uid}-dlg-title`}>
        <div className="dialog-head">
          <h1 id={`${uid}-dlg-title`}>{editing ? `Edit Trigger — ${editing.name}` : 'New Trigger'}</h1>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => dialogRef.current?.close('cancel')}
          >
            Close
          </button>
        </div>
        <form onSubmit={handleSave}>
          <div className="dialog-body form-grid">
            <div className="field-row">
              <div className="field">
                <label htmlFor={`${uid}-name`}>Name *</label>
                <input
                  id={`${uid}-name`}
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Someone Home"
                />
              </div>

              {!editing && (
                <div className="field">
                  <label htmlFor={`${uid}-id`}>Slug ID (Optional)</label>
                  <input
                    id={`${uid}-id`}
                    type="text"
                    value={customId}
                    onChange={(e) => setCustomId(e.target.value)}
                    placeholder="auto-generated from name"
                  />
                  <span className="hint">REST URL: /api/triggers/&lt;id&gt;/trigger</span>
                </div>
              )}
            </div>

            <div className="field">
              <label htmlFor={`${uid}-desc`}>Description (Optional)</label>
              <input
                id={`${uid}-desc`}
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Increases check-in rate while someone is home..."
              />
            </div>

            <div className="field-row">
              <div className="field">
                <label htmlFor={`${uid}-prio`}>Priority</label>
                <input
                  id={`${uid}-prio`}
                  type="number"
                  value={priority}
                  onChange={(e) => setPriority(Number(e.target.value))}
                />
                <span className="hint">Higher priority overrides lower priority fields during layered merge.</span>
              </div>
              <div className="field">
                <label htmlFor={`${uid}-ttl`}>Max Active Duration (s)</label>
                <input
                  id={`${uid}-ttl`}
                  type="number"
                  min={0}
                  value={maxActiveSec}
                  onChange={(e) => setMaxActiveSec(Number(e.target.value))}
                />
                <span className="hint">0 = stay active until manually cleared or HA condition clears.</span>
              </div>
            </div>

            <div className="inspector-section">
              <div className="inspector-section-head">
                <span className="inspector-section-title">Home Assistant Auto-Trigger Rule</span>
                <div className="checkbox-row" style={{ margin: 0 }}>
                  <input
                    id={`${uid}-ha-en`}
                    type="checkbox"
                    checked={haRule.enabled}
                    onChange={(e) => setHaRule((prev) => ({ ...prev, enabled: e.target.checked }))}
                  />
                  <label htmlFor={`${uid}-ha-en`}>Enable HA WebSocket rule</label>
                </div>
              </div>

              <div className="field-row">
                <div className="field">
                  <label htmlFor={`${uid}-ha-match`}>Condition Match</label>
                  <select
                    id={`${uid}-ha-match`}
                    value={haRule.match}
                    onChange={(e) =>
                      setHaRule((prev) => ({ ...prev, match: e.target.value === 'any' ? 'any' : 'all' }))
                    }
                  >
                    <option value="all">ALL conditions must match (AND)</option>
                    <option value="any">ANY condition matches (OR)</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor={`${uid}-ha-for`}>Hold True For (s)</label>
                  <input
                    id={`${uid}-ha-for`}
                    type="number"
                    min={0}
                    value={haRule.forSeconds ?? 0}
                    onChange={(e) => setHaRule((prev) => ({ ...prev, forSeconds: Number(e.target.value) }))}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`${uid}-ha-clear`}>Hold False To Clear (s)</label>
                  <input
                    id={`${uid}-ha-clear`}
                    type="number"
                    min={0}
                    value={haRule.clearForSeconds ?? 0}
                    onChange={(e) => setHaRule((prev) => ({ ...prev, clearForSeconds: Number(e.target.value) }))}
                  />
                </div>
              </div>

              <div className="form-grid" style={{ gap: '0.45rem' }}>
                {haRule.conditions.map((cond, idx) => (
                  <div className="ha-rule-cond-row" key={idx}>
                    <HaEntityPicker
                      value={cond.entityId}
                      onChange={(entityId) => updateCond(idx, { entityId })}
                      placeholder="binary_sensor.someone_home"
                    />
                    <input
                      type="text"
                      value={cond.attribute ?? ''}
                      placeholder="attribute"
                      title="Optional entity attribute"
                      onChange={(e) => updateCond(idx, { attribute: e.target.value })}
                    />
                    <select
                      value={cond.operator}
                      onChange={(e) => updateCond(idx, { operator: e.target.value as TriggerHaOperator })}
                    >
                      {(Object.keys(OP_LABELS) as TriggerHaOperator[]).map((op) => (
                        <option key={op} value={op}>
                          {OP_LABELS[op]}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      value={cond.value}
                      placeholder="value (e.g. on)"
                      onChange={(e) => updateCond(idx, { value: e.target.value })}
                    />
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={haRule.conditions.length <= 1}
                      onClick={() =>
                        setHaRule((prev) => ({
                          ...prev,
                          conditions: prev.conditions.filter((_, i) => i !== idx),
                        }))
                      }
                      title="Remove condition"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() =>
                      setHaRule((prev) => ({
                        ...prev,
                        conditions: [...prev.conditions, { entityId: '', operator: 'eq', value: 'on' }],
                      }))
                    }
                  >
                    <Plus size={12} /> Add Condition
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div className="dialog-foot">
            <button
              type="button"
              className="btn"
              onClick={() => dialogRef.current?.close('cancel')}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={busyId !== null}>
              {editing ? 'Save Changes' : 'Create Trigger'}
            </button>
          </div>
        </form>
      </dialog>
    </div>
  );
}
