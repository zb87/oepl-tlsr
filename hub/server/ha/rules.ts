import type { TriggerHaCondition, TriggerHaRule } from '../../shared/types.js';
import type { HaEntityState } from './types.js';

export interface EvaluatedHaRule {
  matched: boolean;
  reason: string;
  entityIds: string[];
}

function extractEntityValue(state: HaEntityState, attribute?: string): unknown {
  if (attribute && attribute.trim()) {
    return state.attributes?.[attribute.trim()];
  }
  return state.state;
}

function parseFiniteNumber(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const lower = trimmed.toLowerCase();
    if (lower === 'unavailable' || lower === 'unknown' || lower === 'none') return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

export function evaluateHaCondition(
  cond: TriggerHaCondition,
  state: HaEntityState | undefined
): { matched: boolean; summary: string } {
  const targetLabel = cond.attribute ? `${cond.entityId}.${cond.attribute}` : cond.entityId;
  if (!state) {
    return { matched: false, summary: `${targetLabel} missing` };
  }

  const rawVal = extractEntityValue(state, cond.attribute);
  const actualStr = rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();
  const actualLower = actualStr.toLowerCase();
  const expectedStr = String(cond.value ?? '').trim();
  const expectedLower = expectedStr.toLowerCase();

  switch (cond.operator) {
    case 'eq': {
      const aNum = parseFiniteNumber(rawVal);
      const bNum = parseFiniteNumber(expectedStr);
      const matched = aNum !== null && bNum !== null ? aNum === bNum : actualLower === expectedLower;
      return { matched, summary: `${targetLabel} (${actualStr || 'empty'}) == ${expectedStr}` };
    }
    case 'neq': {
      const aNum = parseFiniteNumber(rawVal);
      const bNum = parseFiniteNumber(expectedStr);
      const matched = aNum !== null && bNum !== null ? aNum !== bNum : actualLower !== expectedLower;
      return { matched, summary: `${targetLabel} (${actualStr || 'empty'}) != ${expectedStr}` };
    }
    case 'gt':
    case 'gte':
    case 'lt':
    case 'lte': {
      const aNum = parseFiniteNumber(rawVal);
      const bNum = parseFiniteNumber(expectedStr);
      if (aNum === null || bNum === null) {
        return { matched: false, summary: `${targetLabel} (${actualStr || 'unavailable'}) not numeric` };
      }
      const matched =
        cond.operator === 'gt'
          ? aNum > bNum
          : cond.operator === 'gte'
            ? aNum >= bNum
            : cond.operator === 'lt'
              ? aNum < bNum
              : aNum <= bNum;
      const sym = cond.operator === 'gt' ? '>' : cond.operator === 'gte' ? '>=' : cond.operator === 'lt' ? '<' : '<=';
      return { matched, summary: `${targetLabel} (${aNum}) ${sym} ${bNum}` };
    }
    case 'contains': {
      const matched = expectedLower.length > 0 && actualLower.includes(expectedLower);
      return { matched, summary: `${targetLabel} (${actualStr}) contains "${expectedStr}"` };
    }
    case 'in': {
      const choices = expectedStr
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const matched = choices.includes(actualLower);
      return { matched, summary: `${targetLabel} (${actualStr}) in [${choices.join(', ')}]` };
    }
    default:
      return { matched: false, summary: `${targetLabel} unknown operator` };
  }
}

export function evaluateHaRule(
  rule: TriggerHaRule | null | undefined,
  getState: (entityId: string) => HaEntityState | undefined
): EvaluatedHaRule {
  if (!rule || !rule.enabled || !Array.isArray(rule.conditions) || rule.conditions.length === 0) {
    return { matched: false, reason: '', entityIds: [] };
  }

  const entityIds = Array.from(new Set(rule.conditions.map((c) => c.entityId.trim()).filter(Boolean)));
  const results = rule.conditions.map((c) => evaluateHaCondition(c, getState(c.entityId.trim())));

  if (rule.match === 'any') {
    const firstMatch = results.find((r) => r.matched);
    return {
      matched: Boolean(firstMatch),
      reason: firstMatch ? `HA: ${firstMatch.summary}` : '',
      entityIds,
    };
  }

  const allMatched = results.every((r) => r.matched);
  return {
    matched: allMatched,
    reason: allMatched ? `HA: ${results.map((r) => r.summary).join(' & ')}` : '',
    entityIds,
  };
}
