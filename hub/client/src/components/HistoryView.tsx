import { RefreshCw } from 'lucide-react';
import type { RunHistoryDto } from '../../../shared/types';
import { formatLabelBadgeClass, formatPayloadSize } from '../utils/pushFormat';

interface HistoryViewProps {
  runs: RunHistoryDto[];
  loading: boolean;
  onRefresh: () => void;
}

export function HistoryView({ runs, loading, onRefresh }: HistoryViewProps) {
  return (
    <div>
      <div className="section-header">
        <div>
          <h2 className="section-title">Activity &amp; Push Audit Log</h2>
          <p className="section-subtitle">
            Scheduled and manual layout executions, two-stage diff skip reasons, partial fallback alerts, and AP upload results.
          </p>
        </div>
        <button type="button" className="btn" onClick={onRefresh} disabled={loading}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Time</th>
              <th>Layout</th>
              <th>Trigger</th>
              <th>Status</th>
              <th>Data Summary</th>
              <th>Displays</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            {runs.length === 0 ? (
              <tr>
                <td colSpan={7} style={{ textAlign: 'center', padding: '2rem', color: 'var(--muted)' }}>
                  No runs recorded yet. Click &ldquo;Run&rdquo; on a layout or wait for the next schedule tick.
                </td>
              </tr>
            ) : (
              runs.map((r) => {
                const badgeCls =
                  r.status === 'ok'
                    ? 'ok'
                    : r.status === 'unchanged'
                      ? 'accent'
                      : r.status === 'partial'
                        ? 'warn'
                        : 'err';
                return (
                  <tr key={r.id}>
                    <td className="mono">{new Date(r.startedAt).toLocaleString()}</td>
                    <td>
                      <strong>{r.layoutName || r.layoutId}</strong>
                    </td>
                    <td>
                      <span className="badge">{r.trigger}</span>
                    </td>
                    <td>
                      <span className={`badge ${badgeCls}`}>{r.status}</span>
                    </td>
                    <td>{r.summary || '—'}</td>
                    <td className="mono">
                      {r.displaysPushed} pushed / {r.displaysSkipped} skipped ({r.displaysEvaluated} eval)
                    </td>
                    <td>
                      {r.details.length === 0 ? (
                        <span className="mono">No bound displays</span>
                      ) : (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                          {r.details.map((d) => (
                            <span key={d.mac} className="mono">
                              <strong>{d.alias || d.mac}</strong>: {d.action}
                              {d.apName ? ` @ ${d.apName}` : ''}
                              {d.reason ? ` (${d.reason})` : ''}
                              {d.payloadBytes ? (
                                <>
                                  {' · '}
                                  <span className={formatLabelBadgeClass(d.formatLabel)}>
                                    {d.formatLabel}
                                  </span>{' '}
                                  {formatPayloadSize(d.payloadBytes)}
                                </>
                              ) : null}
                              {d.error ? ` · ${d.error}` : ''}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
