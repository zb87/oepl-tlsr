export function formatErrorMessage(err: unknown): string {
  if (!(err instanceof Error)) {
    return String(err);
  }

  const base = (err.message || err.name || 'Error').trim();
  const parts: string[] = [];
  const seen = new Set<unknown>([err]);

  let current: unknown = (err as { cause?: unknown }).cause;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth++) {
    if (typeof current === 'object' && seen.has(current)) {
      break;
    }
    if (typeof current === 'object') {
      seen.add(current);
    }

    let segment = '';
    if (typeof current === 'object') {
      const obj = current as { code?: unknown; message?: unknown; errors?: unknown; cause?: unknown };
      const code = typeof obj.code === 'string' ? obj.code.trim() : '';
      let message = typeof obj.message === 'string' ? obj.message.trim() : '';

      if (!message && Array.isArray(obj.errors) && obj.errors.length > 0) {
        const inner = obj.errors[0];
        if (inner && typeof inner === 'object') {
          const innerObj = inner as { code?: unknown; message?: unknown };
          const innerCode = typeof innerObj.code === 'string' ? innerObj.code.trim() : '';
          const innerMsg = typeof innerObj.message === 'string' ? innerObj.message.trim() : '';
          if (innerCode && innerMsg && !innerMsg.includes(innerCode)) {
            message = `${innerCode}: ${innerMsg}`;
          } else {
            message = innerMsg || innerCode;
          }
        } else if (inner !== undefined && inner !== null) {
          message = String(inner).trim();
        }
      }

      if (code && message && !message.includes(code)) {
        segment = `${code}: ${message}`;
      } else {
        segment = message || code;
      }

      current = obj.cause;
    } else {
      segment = String(current).trim();
      current = undefined;
    }

    if (segment && !base.includes(segment) && !parts.includes(segment)) {
      parts.push(segment);
    }
  }

  return parts.length > 0 ? `${base} (${parts.join(' -> ')})` : base;
}
