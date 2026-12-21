import { useEffect, useId, useRef, useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Pencil,
  Plus,
  Power,
  Radio,
  RefreshCw,
  Trash2,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { ApStatusDto, ApTestResultDto, TagWithBindingDto } from '../../../shared/types';
import { api } from '../api';

interface AccessPointsViewProps {
  aps: ApStatusDto[];
  tags: TagWithBindingDto[];
  syncing: boolean;
  onSyncAll: () => void;
  onRefresh: () => void;
  notify: (msg: string, isError?: boolean) => void;
}

interface ApFormState {
  name: string;
  baseUrl: string;
  uiUrl: string;
  sortOrder: number;
  enabled: boolean;
}

export function AccessPointsView({
  aps,
  tags,
  syncing,
  onSyncAll,
  onRefresh,
  notify,
}: AccessPointsViewProps) {
  const uid = useId();
  const [busyApId, setBusyApId] = useState<string | null>(null);

  // Add / Edit modal state
  const editDialogRef = useRef<HTMLDialogElement>(null);
  const [editingAp, setEditingAp] = useState<ApStatusDto | null>(null);
  const [formState, setFormState] = useState<ApFormState>({
    name: '',
    baseUrl: '',
    uiUrl: '',
    sortOrder: 0,
    enabled: true,
  });
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<ApTestResultDto | null>(null);
  const [saving, setSaving] = useState(false);

  // Delete confirmation modal state
  const deleteDialogRef = useRef<HTMLDialogElement>(null);
  const [deletingAp, setDeletingAp] = useState<ApStatusDto | null>(null);

  useEffect(() => {
    const dlg = editDialogRef.current;
    if (!dlg) return;
    const onClose = () => {
      dlg.returnValue = '';
    };
    dlg.addEventListener('close', onClose);
    return () => dlg.removeEventListener('close', onClose);
  }, []);

  useEffect(() => {
    const dlg = deleteDialogRef.current;
    if (!dlg) return;
    const onClose = () => {
      dlg.returnValue = '';
    };
    dlg.addEventListener('close', onClose);
    return () => dlg.removeEventListener('close', onClose);
  }, []);

  const openAddModal = () => {
    const nextOrder = aps.reduce((m, a) => Math.max(m, a.sortOrder), -1) + 1;
    setEditingAp(null);
    setFormState({
      name: '',
      baseUrl: 'http://',
      uiUrl: '',
      sortOrder: nextOrder,
      enabled: true,
    });
    setTestResult(null);
    editDialogRef.current?.showModal();
  };

  const openEditModal = (ap: ApStatusDto) => {
    setEditingAp(ap);
    setFormState({
      name: ap.name,
      baseUrl: ap.apUrl,
      uiUrl: ap.apUiUrl && ap.apUiUrl !== ap.apUrl ? ap.apUiUrl : '',
      sortOrder: ap.sortOrder,
      enabled: ap.enabled,
    });
    setTestResult(null);
    editDialogRef.current?.showModal();
  };

  const handleTestConnection = async () => {
    if (!formState.baseUrl.trim()) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testAp(formState.baseUrl);
      setTestResult(res);
      if (res.ok && res.stats?.alias && !formState.name.trim()) {
        setFormState((prev) => ({ ...prev, name: res.stats!.alias }));
      }
    } catch (err) {
      setTestResult({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (editingAp) {
        await api.updateAp(editingAp.id, {
          name: formState.name,
          baseUrl: formState.baseUrl,
          uiUrl: formState.uiUrl,
          sortOrder: formState.sortOrder,
          enabled: formState.enabled,
        });
        notify(`Updated Access Point "${formState.name}"`);
      } else {
        await api.createAp({
          name: formState.name,
          baseUrl: formState.baseUrl,
          uiUrl: formState.uiUrl,
          sortOrder: formState.sortOrder,
          enabled: formState.enabled,
        });
        notify(`Added Access Point "${formState.name}"`);
      }
      editDialogRef.current?.close('saved');
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setSaving(false);
    }
  };

  const handleSyncSingle = async (ap: ApStatusDto) => {
    setBusyApId(ap.id);
    try {
      const res = await api.syncAp(ap.id);
      if (res.ap?.online) {
        notify(`Synced ${res.ap.tags} tag(s) from ${ap.name}`);
      } else {
        notify(`${ap.name}: ${res.ap?.error || 'Offline'}`, Boolean(res.ap?.error));
      }
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyApId(null);
    }
  };

  const handleToggleEnabled = async (ap: ApStatusDto) => {
    setBusyApId(ap.id);
    try {
      await api.updateAp(ap.id, { enabled: !ap.enabled });
      notify(`${!ap.enabled ? 'Enabled' : 'Disabled'} Access Point "${ap.name}"`);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyApId(null);
    }
  };

  const openDeleteModal = (ap: ApStatusDto) => {
    setDeletingAp(ap);
    deleteDialogRef.current?.showModal();
  };

  const handleConfirmDelete = async () => {
    if (!deletingAp) return;
    setBusyApId(deletingAp.id);
    try {
      await api.deleteAp(deletingAp.id);
      deleteDialogRef.current?.close('deleted');
      notify(`Deleted Access Point "${deletingAp.name}"`);
      setDeletingAp(null);
      onRefresh();
    } catch (err) {
      notify(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusyApId(null);
    }
  };

  const pinnedCountForDeleting = deletingAp
    ? tags.filter((t) => t.binding.pinnedApId === deletingAp.id).length
    : 0;
  const activeCountForDeleting = deletingAp
    ? tags.filter((t) => t.activeApId === deletingAp.id).length
    : 0;

  return (
    <div>
      <div className="section-header">
        <div>
          <h2 className="section-title">OEPL Access Points ({aps.length})</h2>
          <p className="section-subtitle">
            Manage multiple ESPHome OEPL APs. Tags are automatically routed to whichever enabled AP heard them most
            recently (or pinned manually per tag).
          </p>
        </div>

        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" className="btn" onClick={onSyncAll} disabled={syncing}>
            <RefreshCw size={15} /> {syncing ? 'Syncing All…' : 'Sync All APs'}
          </button>
          <button type="button" className="btn btn-primary" onClick={openAddModal}>
            <Plus size={15} /> Add Access Point
          </button>
        </div>
      </div>

      {aps.length === 0 ? (
        <div className="card">
          <div className="epd-placeholder">
            No OEPL Access Points configured yet. Click <strong>Add Access Point</strong> to connect your first AP.
          </div>
        </div>
      ) : (
        <div className="cards-grid">
          {aps.map((ap) => {
            const busy = busyApId === ap.id;
            const statusBadge = !ap.enabled ? (
              <span className="badge">Disabled</span>
            ) : ap.online ? (
              <span className="badge ok">
                <Wifi size={11} /> Online
              </span>
            ) : (
              <span className="badge err">
                <WifiOff size={11} /> Offline
              </span>
            );

            return (
              <article className="card" key={ap.id}>
                <div className="card-head">
                  <div>
                    <h3 className="card-title">{ap.name}</h3>
                    <div className="mono">
                      {ap.apUrl}
                      {ap.alias && ap.alias !== ap.name ? ` · ${ap.alias}` : ''}
                    </div>
                  </div>
                  {statusBadge}
                </div>

                <div className="meta-row">
                  <span>
                    <Radio size={13} style={{ verticalAlign: '-2px' }} />{' '}
                    {ap.online && ap.channel === 0 ? 'Scanning…' : ap.channel > 0 ? `Ch ${ap.channel}` : 'Ch —'}
                  </span>
                  <span>
                    <strong>{ap.activeTags}</strong> active / <strong>{ap.tags}</strong> seen tags
                  </span>
                  {ap.pending > 0 && <span className="badge warn">Pending: {ap.pending}</span>}
                </div>

                <div className="mono">
                  {ap.hw}
                  {ap.psramFreeKb !== undefined ? ` · PSRAM ${ap.psramFreeKb} KB` : ''}
                  {ap.spiffsFreeKb !== undefined ? ` · SPIFFS ${ap.spiffsFreeKb} KB` : ''}
                </div>

                <div className="mono">
                  Last synced: {ap.lastSyncAt ? new Date(ap.lastSyncAt).toLocaleString() : 'Never'}
                </div>

                {ap.error && (
                  <div className="badge err" style={{ borderRadius: 8, padding: '0.4rem 0.6rem' }}>
                    {ap.error}
                  </div>
                )}

                <div className="card-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    disabled={busy || !ap.enabled}
                    onClick={() => handleSyncSingle(ap)}
                  >
                    <RefreshCw size={13} /> Sync Now
                  </button>
                  {(ap.apUiUrl || ap.apUrl) && (
                    <a
                      className="btn btn-sm"
                      href={ap.apUiUrl || ap.apUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Console <ExternalLink size={12} />
                    </a>
                  )}
                  <button type="button" className="btn btn-sm" disabled={busy} onClick={() => openEditModal(ap)}>
                    <Pencil size={13} /> Edit
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={busy}
                    onClick={() => handleToggleEnabled(ap)}
                  >
                    <Power size={13} /> {ap.enabled ? 'Disable' : 'Enable'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={busy}
                    onClick={() => openDeleteModal(ap)}
                    aria-label={`Delete ${ap.name}`}
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Add / Edit AP Dialog */}
      <dialog ref={editDialogRef} aria-labelledby={`${uid}-ap-dlg-title`}>
        <div className="dialog-head">
          <h1 id={`${uid}-ap-dlg-title`}>{editingAp ? `Edit Access Point — ${editingAp.name}` : 'Add Access Point'}</h1>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => editDialogRef.current?.close('cancel')}
          >
            Close
          </button>
        </div>

        <form onSubmit={handleSave}>
          <div className="dialog-body form-grid">
            <div className="field">
              <label htmlFor={`${uid}-ap-url`}>AP Base URL (Hub-reachable)</label>
              <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                <input
                  id={`${uid}-ap-url`}
                  type="text"
                  autoFocus
                  required
                  style={{ flex: 1, minWidth: 220 }}
                  placeholder="http://oepl-ap.local"
                  value={formState.baseUrl}
                  onChange={(e) => {
                    setFormState({ ...formState, baseUrl: e.target.value });
                    setTestResult(null);
                  }}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={testing || !formState.baseUrl.trim()}
                  onClick={handleTestConnection}
                >
                  {testing ? 'Testing…' : 'Test Connection'}
                </button>
              </div>
              <span className="hint">HTTP(S) address of the ESPHome OEPL AP on your LAN or VPN.</span>
            </div>

            {testResult && (
              <div
                className={`ap-test-result ${testResult.ok ? 'ok' : 'err'}`}
                role="status"
                aria-live="polite"
              >
                {testResult.ok && testResult.stats ? (
                  <>
                    <CheckCircle2 size={15} />
                    <span>
                      Connected: <strong>{testResult.stats.alias}</strong> · Ch {testResult.stats.channel} ·{' '}
                      {testResult.stats.tags} tags · {testResult.stats.hw}
                    </span>
                  </>
                ) : (
                  <>
                    <WifiOff size={15} />
                    <span>Connection failed: {testResult.error}</span>
                  </>
                )}
              </div>
            )}

            <div className="field-row">
              <div className="field">
                <label htmlFor={`${uid}-ap-name`}>Display Name</label>
                <input
                  id={`${uid}-ap-name`}
                  type="text"
                  required
                  placeholder="Living Room AP"
                  value={formState.name}
                  onChange={(e) => setFormState({ ...formState, name: e.target.value })}
                />
              </div>

              <div className="field">
                <label htmlFor={`${uid}-ap-sort`}>Priority Order</label>
                <input
                  id={`${uid}-ap-sort`}
                  type="number"
                  value={formState.sortOrder}
                  onChange={(e) => setFormState({ ...formState, sortOrder: Number(e.target.value) || 0 })}
                />
                <span className="hint">Lower number wins tie-breaks.</span>
              </div>
            </div>

            <div className="field">
              <label htmlFor={`${uid}-ap-ui-url`}>AP Console UI URL (optional)</label>
              <input
                id={`${uid}-ap-ui-url`}
                type="text"
                placeholder="https://epaper-ap.example.com"
                value={formState.uiUrl}
                onChange={(e) => setFormState({ ...formState, uiUrl: e.target.value })}
              />
              <span className="hint">Browser link for the Console button (defaults to AP Base URL if empty).</span>
            </div>

            <div className="checkbox-row">
              <input
                id={`${uid}-ap-enabled`}
                type="checkbox"
                checked={formState.enabled}
                onChange={(e) => setFormState({ ...formState, enabled: e.target.checked })}
              />
              <label htmlFor={`${uid}-ap-enabled`}>Enable polling &amp; tag routing for this AP</label>
            </div>
          </div>

          <div className="dialog-foot">
            <button
              type="button"
              className="btn"
              onClick={() => editDialogRef.current?.close('cancel')}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={saving}>
              {saving ? 'Saving…' : editingAp ? 'Save Changes' : 'Add Access Point'}
            </button>
          </div>
        </form>
      </dialog>

      {/* Delete Confirmation Dialog */}
      <dialog ref={deleteDialogRef} aria-labelledby={`${uid}-del-dlg-title`}>
        <div className="dialog-head">
          <h1 id={`${uid}-del-dlg-title`}>Delete Access Point?</h1>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => deleteDialogRef.current?.close('cancel')}
          >
            Close
          </button>
        </div>
        <div className="dialog-body form-grid">
          <p style={{ margin: 0 }}>
            Remove <strong>{deletingAp?.name}</strong> ({deletingAp?.apUrl})?
          </p>
          {(activeCountForDeleting > 0 || pinnedCountForDeleting > 0) && (
            <div className="badge warn" style={{ borderRadius: 8, padding: '0.5rem 0.7rem', whiteSpace: 'normal' }}>
              {activeCountForDeleting} tag(s) currently route through this AP
              {pinnedCountForDeleting > 0 ? ` (${pinnedCountForDeleting} pinned)` : ''}. Pinned tags will revert to
              Auto routing and fail over to any other enabled AP that has seen them.
            </div>
          )}
        </div>
        <div className="dialog-foot">
          <button
            type="button"
            className="btn"
            autoFocus
            onClick={() => deleteDialogRef.current?.close('cancel')}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={busyApId === deletingAp?.id}
            onClick={handleConfirmDelete}
          >
            Delete Access Point
          </button>
        </div>
      </dialog>
    </div>
  );
}
