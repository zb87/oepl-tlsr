import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { RefreshCw, Wifi } from 'lucide-react';
import type { HaStatusDto, PluginMeta, PluginRecentPlaceDto } from '../../../shared/types';
import { api } from '../api';
import { SchemaForm } from './SchemaForm';

interface PluginSettingsDialogProps {
  dialogRef: React.RefObject<HTMLDialogElement | null>;
  plugins: PluginMeta[];
  haStatus?: HaStatusDto | null;
  onSaved: () => void;
  onRecentPlacesChange?: (pluginId: string, fieldKey: string, items: PluginRecentPlaceDto[]) => void;
  notify: (msg: string, isError?: boolean) => void;
}

export function PluginSettingsDialog({
  dialogRef,
  plugins,
  haStatus,
  onSaved,
  onRecentPlacesChange,
  notify,
}: PluginSettingsDialogProps) {
  const uid = useId();
  const configurablePlugins = plugins.filter((p) => p.globalConfigSchema.length > 0);
  const [drafts, setDrafts] = useState<Record<string, Record<string, unknown>>>({});
  const [saving, setSaving] = useState(false);
  const [testingHa, setTestingHa] = useState(false);
  const [haTestMsg, setHaTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const globalConfigsKey = useMemo(
    () => JSON.stringify(configurablePlugins.map((p) => [p.id, p.globalConfig ?? {}])),
    [configurablePlugins]
  );

  const resetDrafts = useCallback(() => {
    const next: Record<string, Record<string, unknown>> = {};
    for (const p of configurablePlugins) {
      next[p.id] = { ...(p.globalConfig ?? {}) };
    }
    setDrafts(next);
  }, [configurablePlugins]);

  useEffect(() => {
    resetDrafts();
    // Only reset drafts when saved globalConfig values actually change (not on recentPlaces updates)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [globalConfigsKey]);

  const handleTestHa = async () => {
    const draft = drafts['home-assistant'] ?? {};
    setTestingHa(true);
    setHaTestMsg(null);
    try {
      const res = await api.testHa({
        baseUrl: typeof draft.baseUrl === 'string' ? draft.baseUrl : undefined,
        accessToken: typeof draft.accessToken === 'string' ? draft.accessToken : undefined,
      });
      if (res.ok) {
        setHaTestMsg({ ok: true, text: res.message || `Connected (${res.entityCount ?? 0} entities)` });
      } else {
        setHaTestMsg({ ok: false, text: res.error || 'Connection failed' });
      }
    } catch (err) {
      setHaTestMsg({ ok: false, text: err instanceof Error ? err.message : String(err) });
    } finally {
      setTestingHa(false);
    }
  };

  const handleSaveAll = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      for (const p of configurablePlugins) {
        await api.updatePluginSettings(p.id, drafts[p.id] ?? p.globalConfig ?? {});
      }
      dialogRef.current?.close('saved');
      notify('Updated plugin global settings');
      onSaved();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="wide"
      aria-labelledby={`${uid}-title`}
      onClose={resetDrafts}
    >
      <div className="dialog-head">
        <h1 id={`${uid}-title`}>Plugin Global Settings</h1>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => dialogRef.current?.close('cancel')}
        >
          Close
        </button>
      </div>
      <form onSubmit={handleSaveAll}>
        <div className="dialog-body form-grid">
          <p className="hint" style={{ margin: 0 }}>
            Global plugin settings (such as API URLs and default Station / Postal Code) apply across all tiles unless a tile explicitly overrides them.
          </p>
          {configurablePlugins.length === 0 ? (
            <div className="epd-placeholder">No plugins expose global settings.</div>
          ) : (
            configurablePlugins.map((p) => (
              <section key={p.id} className="plugin-settings-card">
                <div style={{ marginBottom: '0.65rem', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div>
                    <h3 className="card-title">{p.name}</h3>
                    <div className="hint">{p.description}</div>
                  </div>
                  {p.id === 'home-assistant' && (
                    <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', flexWrap: 'wrap' }}>
                      {haStatus?.configured ? (
                        <span className={`badge ${haStatus.connected ? 'ok' : 'err'}`} title={haStatus.lastError || undefined}>
                          <Wifi size={11} />
                          {haStatus.connected
                            ? `WS Live · ${haStatus.entityCount} entities`
                            : haStatus.connecting
                              ? 'Connecting…'
                              : haStatus.lastError || 'Disconnected'}
                        </span>
                      ) : (
                        <span className="badge">Not configured</span>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={testingHa}
                        onClick={() => void handleTestHa()}
                      >
                        <RefreshCw size={12} /> {testingHa ? 'Testing…' : 'Test Connection'}
                      </button>
                    </div>
                  )}
                </div>
                {p.id === 'home-assistant' && haTestMsg && (
                  <div
                    className={`badge ${haTestMsg.ok ? 'ok' : 'err'}`}
                    style={{ marginBottom: '0.6rem', borderRadius: 8, padding: '0.4rem 0.6rem' }}
                  >
                    {haTestMsg.text}
                  </div>
                )}
                <SchemaForm
                  schema={p.globalConfigSchema}
                  value={drafts[p.id] ?? p.globalConfig ?? {}}
                  pluginId={p.id}
                  recentPlacesByField={p.recentPlaces}
                  onRecentPlacesChange={
                    onRecentPlacesChange
                      ? (fieldKey, items) => onRecentPlacesChange(p.id, fieldKey, items)
                      : undefined
                  }
                  lookupContext={drafts[p.id] ?? p.globalConfig ?? {}}
                  onChange={(next) => setDrafts((prev) => ({ ...prev, [p.id]: next }))}
                  notify={notify}
                />
              </section>
            ))
          )}
        </div>
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            onClick={() => dialogRef.current?.close('cancel')}
          >
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Global Settings'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
