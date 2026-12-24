export function formatPayloadSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function formatLabelBadgeClass(formatLabel?: string | null): string {
  switch (formatLabel) {
    case 'SelG5-BW-Fast':
      return 'badge ok';
    case 'SelG5-BW':
      return 'badge accent';
    case 'SelG5-BWR':
      return 'badge warn';
    default:
      return 'badge';
  }
}
