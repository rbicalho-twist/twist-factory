/** A store timestamp in the operator's locale. */
export const formatTime = (iso: string | null): string =>
  iso === null ? '—' : new Date(iso).toLocaleString()
