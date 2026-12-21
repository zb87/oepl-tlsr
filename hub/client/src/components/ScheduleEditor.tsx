import { useEffect, useId, useState } from 'react';
import { Plus, X } from 'lucide-react';
import type { ScheduleConfig } from '../../../shared/types';
import { api } from '../api';

interface ScheduleEditorProps {
  value: ScheduleConfig;
  onChange: (next: ScheduleConfig) => void;
}

export function ScheduleEditor({ value, onChange }: ScheduleEditorProps) {
  const uid = useId();
  const [newTime, setNewTime] = useState('09:05');
  const [nextRuns, setNextRuns] = useState<string[]>([]);

  useEffect(() => {
    let active = true;
    api
      .previewSchedule(value)
      .then((res) => {
        if (active) setNextRuns(res.nextRuns);
      })
      .catch(() => {
        if (active) setNextRuns([]);
      });
    return () => {
      active = false;
    };
  }, [value]);

  const setMode = (mode: ScheduleConfig['mode']) => {
    const tz = value.timezone || 'Europe/Zurich';
    if (mode === 'daily_times') {
      onChange({ mode: 'daily_times', times: ['00:05', '06:05', '12:05', '18:05'], timezone: tz });
    } else if (mode === 'interval') {
      onChange({ mode: 'interval', everyMinutes: 60, activeFrom: '06:00', activeTo: '23:00', timezone: tz });
    } else {
      onChange({ mode: 'cron', expression: '5 0,6,12,18 * * *', timezone: tz });
    }
  };

  const addDailyTime = () => {
    if (value.mode !== 'daily_times') return;
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(newTime)) return;
    const next = Array.from(new Set([...value.times, newTime])).sort();
    onChange({ ...value, times: next });
  };

  const removeDailyTime = (t: string) => {
    if (value.mode !== 'daily_times') return;
    onChange({ ...value, times: value.times.filter((x) => x !== t) });
  };

  return (
    <div className="form-grid">
      <div className="field">
        <label htmlFor={`${uid}-mode`}>Refresh Schedule Mode</label>
        <select
          id={`${uid}-mode`}
          value={value.mode}
          onChange={(e) => setMode(e.target.value as ScheduleConfig['mode'])}
        >
          <option value="daily_times">Daily Fixed Times (e.g. 00:05, 06:05, 12:05, 18:05)</option>
          <option value="interval">Fixed Interval (Every N minutes)</option>
          <option value="cron">Custom Cron Expression</option>
        </select>
      </div>

      {value.mode === 'daily_times' && (
        <div className="field">
          <label htmlFor={`${uid}-add-time`}>Pull &amp; Update Times ({value.timezone || 'Europe/Zurich'})</label>
          <div className="time-chips">
            {value.times.map((t) => (
              <span className="time-chip" key={t}>
                {t}
                <button
                  type="button"
                  aria-label={`Remove ${t}`}
                  onClick={() => removeDailyTime(t)}
                  title="Remove time"
                >
                  <X size={13} />
                </button>
              </span>
            ))}
            <input
              id={`${uid}-add-time`}
              type="time"
              value={newTime}
              onChange={(e) => setNewTime(e.target.value)}
            />
            <button type="button" className="btn btn-sm" onClick={addDailyTime}>
              <Plus size={14} /> Add Time
            </button>
          </div>
          <span className="hint">Tip: 5 minutes past the hour (e.g. 00:05, 06:05) lets upstream forecasts settle first.</span>
        </div>
      )}

      {value.mode === 'interval' && (
        <div className="field-row">
          <div className="field">
            <label htmlFor={`${uid}-every`}>Interval (minutes)</label>
            <input
              id={`${uid}-every`}
              type="number"
              min={1}
              max={1440}
              value={value.everyMinutes}
              onChange={(e) => onChange({ ...value, everyMinutes: Number(e.target.value) })}
            />
          </div>
          <div className="field">
            <label htmlFor={`${uid}-from`}>Active From (optional)</label>
            <input
              id={`${uid}-from`}
              type="time"
              value={value.activeFrom ?? ''}
              onChange={(e) => onChange({ ...value, activeFrom: e.target.value || undefined })}
            />
          </div>
          <div className="field">
            <label htmlFor={`${uid}-to`}>Active Until (optional)</label>
            <input
              id={`${uid}-to`}
              type="time"
              value={value.activeTo ?? ''}
              onChange={(e) => onChange({ ...value, activeTo: e.target.value || undefined })}
            />
          </div>
        </div>
      )}

      {value.mode === 'cron' && (
        <div className="field">
          <label htmlFor={`${uid}-cron`}>Cron Expression (5 fields)</label>
          <input
            id={`${uid}-cron`}
            type="text"
            value={value.expression}
            placeholder="5 0,6,12,18 * * *"
            onChange={(e) => onChange({ ...value, expression: e.target.value })}
          />
          <span className="hint">Evaluated in timezone {value.timezone || 'Europe/Zurich'}.</span>
        </div>
      )}

      <div className="next-runs-box">
        <strong>Next Scheduled Runs ({value.timezone || 'Europe/Zurich'}):</strong>
        {nextRuns.length === 0 ? (
          <div className="hint">No upcoming runs matched.</div>
        ) : (
          <div className="mono" style={{ marginTop: 4 }}>
            {nextRuns
              .slice(0, 4)
              .map((iso) =>
                new Date(iso).toLocaleString('en-GB', {
                  timeZone: value.timezone || 'Europe/Zurich',
                  month: 'short',
                  day: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              )
              .join('  ·  ')}
          </div>
        )}
      </div>
    </div>
  );
}
