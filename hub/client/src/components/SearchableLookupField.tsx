import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { ChevronDown, Clock, Loader2, Search, Trash2, X } from 'lucide-react';
import type {
  ConfigFieldLookupSpec,
  PluginLookupItem,
  PluginRecentPlaceDto,
} from '../../../shared/types';
import { api } from '../api';

interface SearchableLookupFieldProps {
  id?: string;
  name?: string;
  pluginId: string;
  fieldKey: string;
  value: string;
  onChange: (nextValue: string, selectedItem?: PluginLookupItem) => void;
  lookup: ConfigFieldLookupSpec;
  placeholder?: string;
  globalDefault?: string;
  required?: boolean;
  ariaDescribedBy?: string;
  recentPlaces?: PluginRecentPlaceDto[];
  onRecentPlacesChange?: (items: PluginRecentPlaceDto[]) => void;
  lookupContext?: Record<string, unknown>;
  extraParams?: Record<string, unknown>;
}

type DropdownEntry =
  | { kind: 'recent'; item: PluginRecentPlaceDto }
  | { kind: 'result'; item: PluginLookupItem }
  | { kind: 'manual'; value: string };

const STRICT_ID_RE = /^(?:\d{4,8}|ch:\d+:sloid:[\w:]+)$/i;

function pluralizeEntity(noun: string): string {
  const n = noun.trim().toLowerCase();
  if (!n) return 'items';
  if (n.endsWith('y') && !/[aeiou]y$/.test(n)) return `${n.slice(0, -1)}ies`;
  if (n.endsWith('s')) return `${n}es`;
  return `${n}s`;
}

function supportsCssAnchorPositioning(): boolean {
  try {
    return (
      typeof CSS !== 'undefined' &&
      typeof CSS.supports === 'function' &&
      CSS.supports('position-area: block-end')
    );
  } catch {
    return false;
  }
}

export function SearchableLookupField({
  id,
  name,
  pluginId,
  fieldKey,
  value,
  onChange,
  lookup,
  placeholder,
  globalDefault,
  required,
  ariaDescribedBy,
  recentPlaces,
  onRecentPlacesChange,
  lookupContext,
  extraParams,
}: SearchableLookupFieldProps) {
  const uid = useId();
  const inputId = id ?? `${uid}-input`;
  const listboxId = `${uid}-listbox`;
  const statusId = `${uid}-status`;
  const anchorName = `--lookup-${uid.replace(/[^a-zA-Z0-9_-]/g, '')}`;

  const wrapRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const isSelectingRef = useRef(false);

  const minQueryLength = lookup.minQueryLength ?? 1;
  const recordRecents = lookup.recordRecents !== false;
  const allowAnyManual = Boolean(lookup.allowAnyManualInput);
  const entityNoun = lookup.entityLabel || 'item';
  const entityPlural = pluralizeEntity(entityNoun);

  const [open, setOpen] = useState(false);
  const [queryText, setQueryText] = useState(value);
  const [hasTyped, setHasTyped] = useState(false);
  const [results, setResults] = useState<PluginLookupItem[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState<number>(-1);
  const [localRecents, setLocalRecents] = useState<PluginRecentPlaceDto[]>([]);
  const [recentsFetched, setRecentsFetched] = useState(false);
  const [lastSelected, setLastSelected] = useState<PluginLookupItem | null>(null);
  const [fallbackStyle, setFallbackStyle] = useState<React.CSSProperties | undefined>(undefined);

  const effectiveRecents = recentPlaces ?? localRecents;

  // Keep input text in sync when controlled value changes externally
  useEffect(() => {
    if (!open) {
      setQueryText(value);
      setHasTyped(false);
    }
  }, [value, open]);

  // Lazy-fetch recents for standalone usages (e.g. TriggersView, HaEntityListEditor)
  useEffect(() => {
    if (!open || !recordRecents || recentPlaces !== undefined || recentsFetched) return;
    let cancelled = false;
    api
      .getPluginRecents(pluginId, fieldKey, 10)
      .then((res) => {
        if (!cancelled) {
          setLocalRecents(res.items);
          setRecentsFetched(true);
        }
      })
      .catch(() => {
        if (!cancelled) setRecentsFetched(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, recordRecents, recentPlaces, recentsFetched, pluginId, fieldKey]);

  const updateRecents = useCallback(
    (items: PluginRecentPlaceDto[]) => {
      if (onRecentPlacesChange) {
        onRecentPlacesChange(items);
      } else {
        setLocalRecents(items);
      }
    },
    [onRecentPlacesChange]
  );

  // Known label for current value (shown as subtle badge)
  const resolvedCurrent = useMemo<PluginLookupItem | null>(() => {
    if (!value) return null;
    if (lastSelected && lastSelected.value === value && lastSelected.label !== value) {
      return lastSelected;
    }
    const fromRecent = effectiveRecents.find((r) => r.value === value && r.label && r.label !== value);
    return fromRecent ?? null;
  }, [value, lastSelected, effectiveRecents]);

  // Enrich placeholder for empty override with global default label if known
  const effectivePlaceholder = useMemo(() => {
    if (globalDefault && globalDefault.trim() !== '') {
      const def = globalDefault.trim();
      const matched = effectiveRecents.find((r) => r.value === def && r.label && r.label !== def);
      return matched ? `Global: ${matched.label} (${def})` : `Global: ${def}`;
    }
    return lookup.searchPlaceholder || placeholder || `Search ${entityNoun}…`;
  }, [globalDefault, effectiveRecents, lookup.searchPlaceholder, placeholder, entityNoun]);

  // Stable key for contextKeys & extraParams
  const contextKeySerialized = useMemo(() => {
    const keys = lookup.contextKeys ?? [];
    if (keys.length === 0 || !lookupContext) return '';
    const subset: Record<string, unknown> = {};
    for (const k of keys) {
      if (lookupContext[k] !== undefined) subset[k] = lookupContext[k];
    }
    return JSON.stringify(subset);
  }, [lookup.contextKeys, lookupContext]);

  const paramsSerialized = useMemo(() => {
    return extraParams ? JSON.stringify(extraParams) : '';
  }, [extraParams]);

  // Position top-layer popover cleanly (native anchor positioning when supported, fixed fallback otherwise)
  const syncPopoverPosition = useCallback(() => {
    const pop = popoverRef.current;
    const wrap = wrapRef.current;
    if (!pop || !wrap) return;
    if (supportsCssAnchorPositioning()) {
      const rect = wrap.getBoundingClientRect();
      setFallbackStyle({
        width: `${Math.max(240, Math.round(rect.width))}px`,
      });
      return;
    }
    const rect = wrap.getBoundingClientRect();
    const width = Math.min(window.innerWidth - 16, Math.max(240, Math.round(rect.width)));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    const spaceAbove = rect.top - 10;
    const openUp = spaceBelow < 210 && spaceAbove > spaceBelow;
    const maxHeight = Math.max(140, Math.min(320, openUp ? spaceAbove : spaceBelow));
    setFallbackStyle({
      position: 'fixed',
      left: `${Math.round(left)}px`,
      width: `${width}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
      ...(openUp
        ? { bottom: `${Math.round(window.innerHeight - rect.top + 4)}px`, top: 'auto' }
        : { top: `${Math.round(rect.bottom + 4)}px`, bottom: 'auto' }),
      margin: 0,
    });
  }, []);

  // Show/hide native top-layer popover when `open` changes
  useEffect(() => {
    const pop = popoverRef.current as (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void }) | null;
    if (!pop) return;
    if (open) {
      syncPopoverPosition();
      try {
        if (!pop.matches(':popover-open') && pop.showPopover) {
          pop.showPopover();
        }
      } catch {
        // fallback browser without popover support still displays via inline conditional/class
      }
      const onReposition = () => syncPopoverPosition();
      window.addEventListener('resize', onReposition);
      window.addEventListener('scroll', onReposition, true);
      return () => {
        window.removeEventListener('resize', onReposition);
        window.removeEventListener('scroll', onReposition, true);
      };
    } else {
      try {
        if (pop.matches(':popover-open') && pop.hidePopover) {
          pop.hidePopover();
        }
      } catch {
        // ignore
      }
    }
  }, [open, syncPopoverPosition]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        wrapRef.current?.contains(target) ||
        popoverRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [open]);

  // Debounced remote lookup
  const trimmedQuery = queryText.trim();
  const shouldFetchRemote =
    open &&
    (minQueryLength === 0
      ? true
      : hasTyped && trimmedQuery.length >= minQueryLength);

  useEffect(() => {
    if (!shouldFetchRemote) {
      abortRef.current?.abort();
      setLoading(false);
      setError(null);
      setNotice(null);
      if (!hasTyped && minQueryLength > 0) setResults([]);
      return;
    }

    const effectiveQuery = minQueryLength === 0 && !hasTyped ? '' : trimmedQuery;
    const debounceMs = minQueryLength === 0 ? 150 : 250;
    const timer = window.setTimeout(async () => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setLoading(true);
      setError(null);
      setNotice(null);
      try {
        const ctxPayload = contextKeySerialized
          ? (JSON.parse(contextKeySerialized) as Record<string, unknown>)
          : undefined;
        const paramsPayload = paramsSerialized
          ? (JSON.parse(paramsSerialized) as Record<string, unknown>)
          : undefined;
        const res = await api.lookupPluginField(
          pluginId,
          {
            fieldKey,
            query: effectiveQuery,
            limit: lookup.limit ?? 12,
            ...(ctxPayload ? { context: ctxPayload } : {}),
            ...(paramsPayload ? { params: paramsPayload } : {}),
          },
          ctrl.signal
        );
        if (!ctrl.signal.aborted) {
          setResults(res.items);
          setNotice(res.notice ?? null);
          setActiveIdx(res.items.length > 0 ? 0 : -1);
        }
      } catch (err) {
        if (!ctrl.signal.aborted) {
          setResults([]);
          setError(err instanceof Error ? err.message : String(err));
          setActiveIdx(-1);
        }
      } finally {
        if (!ctrl.signal.aborted) {
          setLoading(false);
        }
      }
    }, debounceMs);

    return () => {
      window.clearTimeout(timer);
      abortRef.current?.abort();
    };
  }, [
    shouldFetchRemote,
    trimmedQuery,
    hasTyped,
    minQueryLength,
    pluginId,
    fieldKey,
    lookup.limit,
    contextKeySerialized,
    paramsSerialized,
  ]);

  // Build visible flat options list for keyboard navigation
  const showRecentsSection =
    recordRecents &&
    effectiveRecents.length > 0 &&
    (!hasTyped || trimmedQuery === '' || minQueryLength === 0);

  const visibleRecents = useMemo(() => {
    if (!showRecentsSection) return [];
    if (!hasTyped || trimmedQuery === '') return effectiveRecents;
    const qLower = trimmedQuery.toLowerCase();
    return effectiveRecents.filter(
      (r) => r.value.toLowerCase().includes(qLower) || r.label.toLowerCase().includes(qLower)
    );
  }, [showRecentsSection, effectiveRecents, hasTyped, trimmedQuery]);

  const dedupedResults = useMemo(() => {
    if (!shouldFetchRemote) return [];
    if (visibleRecents.length === 0) return results;
    const recentVals = new Set(visibleRecents.map((r) => r.value));
    return results.filter((r) => !recentVals.has(r.value));
  }, [shouldFetchRemote, visibleRecents, results]);

  const showManualOption =
    hasTyped &&
    trimmedQuery.length > 0 &&
    !dedupedResults.some((r) => r.value.toLowerCase() === trimmedQuery.toLowerCase()) &&
    !visibleRecents.some((r) => r.value.toLowerCase() === trimmedQuery.toLowerCase());

  const flatEntries = useMemo<DropdownEntry[]>(() => {
    const list: DropdownEntry[] = [];
    for (const item of visibleRecents) list.push({ kind: 'recent', item });
    for (const item of dedupedResults) list.push({ kind: 'result', item });
    if (showManualOption) list.push({ kind: 'manual', value: trimmedQuery });
    return list;
  }, [visibleRecents, dedupedResults, showManualOption, trimmedQuery]);

  const handleSelectItem = (item: PluginLookupItem) => {
    isSelectingRef.current = true;
    setLastSelected(item);
    setQueryText(item.value);
    setHasTyped(false);
    setOpen(false);
    setActiveIdx(-1);
    onChange(item.value, item);

    if (recordRecents) {
      api
        .recordPluginRecent(pluginId, {
          fieldKey,
          value: item.value,
          label: item.label,
          subtitle: item.subtitle,
          badge: item.badge,
          meta: item.meta,
        })
        .then((res) => updateRecents(res.items))
        .catch(() => {
          // non-fatal
        });
    }
    window.setTimeout(() => {
      isSelectingRef.current = false;
    }, 0);
  };

  const handleSelectManual = (raw: string) => {
    const trimmed = raw.trim();
    const item: PluginLookupItem = { value: trimmed, label: trimmed };
    isSelectingRef.current = true;
    setLastSelected(null);
    setQueryText(trimmed);
    setHasTyped(false);
    setOpen(false);
    setActiveIdx(-1);
    onChange(trimmed, item);
    window.setTimeout(() => {
      isSelectingRef.current = false;
    }, 0);
  };

  const handleRemoveRecent = (e: React.MouseEvent, recentValue: string) => {
    e.preventDefault();
    e.stopPropagation();
    api
      .deletePluginRecent(pluginId, fieldKey, recentValue)
      .then((res) => updateRecents(res.items))
      .catch(() => {
        // non-fatal
      });
  };

  const handleClearAllRecents = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    api
      .clearPluginRecents(pluginId, fieldKey)
      .then((res) => updateRecents(res.items))
      .catch(() => {
        // non-fatal
      });
  };

  const handleBlur = () => {
    if (isSelectingRef.current) return;
    if (!hasTyped) return;

    const trimmed = queryText.trim();
    if (trimmed === '') {
      onChange('');
      setQueryText('');
      setHasTyped(false);
      return;
    }
    if (allowAnyManual || STRICT_ID_RE.test(trimmed)) {
      if (trimmed !== value) {
        onChange(trimmed);
      }
      setQueryText(trimmed);
      setHasTyped(false);
      return;
    }
    // Revert uncommitted search prose safely to the previously selected value
    setQueryText(value);
    setHasTyped(false);
  };

  const handleClearValue = () => {
    setLastSelected(null);
    setQueryText('');
    setHasTyped(false);
    setResults([]);
    onChange('');
    inputRef.current?.focus();
    setOpen(true);
  };

  const activeOptionId =
    open && activeIdx >= 0 && activeIdx < flatEntries.length
      ? `${uid}-opt-${activeIdx}`
      : undefined;

  const statusText = useMemo(() => {
    if (!open) return '';
    if (loading) return `Searching ${entityPlural}…`;
    if (error) return error;
    if (flatEntries.length === 0) return `No matching ${entityPlural}`;
    return `${flatEntries.length} option${flatEntries.length === 1 ? '' : 's'} available`;
  }, [open, loading, error, flatEntries.length, entityPlural]);

  let optionRenderCursor = 0;

  return (
    <div
      className="lookup-field"
      ref={wrapRef}
      style={{ anchorName } as React.CSSProperties}
    >
      <div className="lookup-input-wrap">
        <Search size={13} className="lookup-lead-icon" aria-hidden="true" />
        <input
          ref={inputRef}
          id={inputId}
          name={name}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={activeOptionId}
          aria-describedby={ariaDescribedBy ? `${ariaDescribedBy} ${statusId}` : statusId}
          value={queryText}
          placeholder={effectivePlaceholder}
          required={required}
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className="lookup-input"
          onFocus={() => {
            setOpen(true);
            setActiveIdx(-1);
          }}
          onClick={() => {
            if (!open) setOpen(true);
          }}
          onChange={(e) => {
            const next = e.target.value;
            setQueryText(next);
            setHasTyped(true);
            setOpen(true);
            setActiveIdx(0);
          }}
          onBlur={handleBlur}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (!open) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                setOpen(true);
                setActiveIdx(0);
              }
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              setActiveIdx(-1);
              setQueryText(value);
              setHasTyped(false);
              return;
            }
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveIdx((i) => Math.min(flatEntries.length - 1, i + 1));
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveIdx((i) => Math.max(0, i - 1));
              return;
            }
            if (e.key === 'Enter') {
              const entry = activeIdx >= 0 ? flatEntries[activeIdx] : undefined;
              if (entry) {
                e.preventDefault();
                if (entry.kind === 'manual') {
                  handleSelectManual(entry.value);
                } else {
                  handleSelectItem(entry.item);
                }
              } else if (hasTyped && (allowAnyManual || STRICT_ID_RE.test(trimmedQuery))) {
                e.preventDefault();
                handleSelectManual(trimmedQuery);
              }
            }
          }}
        />
        {!hasTyped && resolvedCurrent && (
          <span className="lookup-value-pill" title={`${resolvedCurrent.label} (${resolvedCurrent.value})`}>
            {resolvedCurrent.label}
          </span>
        )}
        {queryText && (
          <button
            type="button"
            className="lookup-icon-btn"
            aria-label={`Clear ${entityNoun}`}
            title="Clear"
            onMouseDown={(e) => e.preventDefault()}
            onClick={handleClearValue}
          >
            <X size={13} />
          </button>
        )}
        <button
          type="button"
          className="lookup-icon-btn"
          aria-label={open ? `Close ${entityNoun} list` : `Open ${entityNoun} list`}
          tabIndex={-1}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (open) {
              setOpen(false);
            } else {
              inputRef.current?.focus();
              setOpen(true);
            }
          }}
        >
          <ChevronDown size={13} />
        </button>
      </div>

      <span id={statusId} role="status" aria-live="polite" className="visually-hidden">
        {statusText}
      </span>

      <div
        ref={popoverRef}
        id={listboxId}
        role="listbox"
        aria-label={`Search ${entityPlural}`}
        {...({ popover: 'manual' } as Record<string, string>)}
        className="lookup-popover"
        style={{
          ...(supportsCssAnchorPositioning() ? ({ positionAnchor: anchorName } as React.CSSProperties) : {}),
          ...fallbackStyle,
        }}
      >
        {visibleRecents.length > 0 && (
          <div className="lookup-section">
            <div className="lookup-section-head">
              <span className="lookup-section-title">
                <Clock size={11} aria-hidden="true" /> Recent {entityPlural}
              </span>
              <button
                type="button"
                className="lookup-clear-all"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleClearAllRecents}
              >
                Clear all
              </button>
            </div>
            {visibleRecents.map((item) => {
              const myIdx = optionRenderCursor++;
              return (
                <div
                  key={`recent-${item.value}`}
                  id={`${uid}-opt-${myIdx}`}
                  role="option"
                  aria-selected={myIdx === activeIdx}
                  className={`lookup-option ${myIdx === activeIdx ? 'active' : ''}`}
                  onMouseEnter={() => setActiveIdx(myIdx)}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleSelectItem(item);
                  }}
                >
                  <div className="lookup-option-main">
                    <span className="lookup-option-label">{item.label}</span>
                    {item.subtitle && <span className="lookup-option-sub mono">{item.subtitle}</span>}
                  </div>
                  <div className="lookup-option-right">
                    {item.badge && <span className="lookup-option-badge">{item.badge}</span>}
                    <button
                      type="button"
                      className="lookup-remove-btn"
                      aria-label={`Remove ${item.label} from recents`}
                      title="Remove from recents"
                      onMouseDown={(e) => handleRemoveRecent(e, item.value)}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {shouldFetchRemote && (
          <div className="lookup-section">
            {(visibleRecents.length > 0 || dedupedResults.length > 0 || loading) && (
              <div className="lookup-section-head">
                <span className="lookup-section-title" style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                  {hasTyped && trimmedQuery ? 'Search results' : `Available ${entityPlural}`}
                  {loading && <Loader2 size={11} className="lookup-spin" aria-hidden="true" />}
                </span>
              </div>
            )}
            {loading && dedupedResults.length === 0 && (
              <div className="lookup-empty">
                <Loader2 size={13} className="lookup-spin" aria-hidden="true" /> Searching {entityPlural}…
              </div>
            )}
            {!loading && error && <div className="lookup-error">{error}</div>}
            {!loading && !error && dedupedResults.length === 0 && !showManualOption && (
              <div className="lookup-empty">
                {notice || `No matching ${entityPlural} found.`}
              </div>
            )}
            {!error &&
              dedupedResults.map((item) => {
                const myIdx = optionRenderCursor++;
                return (
                  <div
                    key={`res-${item.value}`}
                    id={`${uid}-opt-${myIdx}`}
                    role="option"
                    aria-selected={myIdx === activeIdx}
                    className={`lookup-option ${myIdx === activeIdx ? 'active' : ''}`}
                    style={loading ? { opacity: 0.65 } : undefined}
                    onMouseEnter={() => setActiveIdx(myIdx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      handleSelectItem(item);
                    }}
                  >
                    <div className="lookup-option-main">
                      <span className="lookup-option-label">{item.label}</span>
                      {item.subtitle && <span className="lookup-option-sub mono">{item.subtitle}</span>}
                    </div>
                    {item.badge && <span className="lookup-option-badge">{item.badge}</span>}
                  </div>
                );
              })}
          </div>
        )}

        {!shouldFetchRemote && visibleRecents.length === 0 && !showManualOption && (
          <div className="lookup-empty">
            Type at least {minQueryLength} character{minQueryLength === 1 ? '' : 's'} to search {entityPlural}, or enter an ID manually.
          </div>
        )}

        {showManualOption && (() => {
          const myIdx = optionRenderCursor++;
          return (
            <div className="lookup-section">
              <div
                id={`${uid}-opt-${myIdx}`}
                role="option"
                aria-selected={myIdx === activeIdx}
                className={`lookup-option lookup-option-manual ${myIdx === activeIdx ? 'active' : ''}`}
                onMouseEnter={() => setActiveIdx(myIdx)}
                onMouseDown={(e) => {
                  e.preventDefault();
                  handleSelectManual(trimmedQuery);
                }}
              >
                <div className="lookup-option-main">
                  <span className="lookup-option-label">Use manual ID: {trimmedQuery}</span>
                </div>
              </div>
            </div>
          );
        })()}
      </div>
    </div>
  );
}
