export function isCurrentPreview(message, selectedEntryId, requestId) {
  return message?.requestId === requestId && message?.entry?.id === selectedEntryId;
}

export function normalizeFilters(snapshot, filters = {}) {
  const normalized = {
    service: filters.service ?? 'all',
    resource: filters.resource ?? 'all',
    query: filters.query ?? '',
  };
  const services = Object.values(snapshot?.services ?? {})
    .filter((service) => (service.entries ?? []).some((entry) => !entry.internal));
  if (normalized.service !== 'all' && !services.some((service) => service.id === normalized.service)) {
    normalized.service = 'all';
  }
  const resources = new Set(services
    .filter((service) => normalized.service === 'all' || service.id === normalized.service)
    .flatMap((service) => service.entries ?? [])
    .filter((entry) => !entry.internal)
    .map((entry) => entry.resource));
  if (normalized.resource !== 'all' && !resources.has(normalized.resource)) normalized.resource = 'all';
  return normalized;
}

export function getVisibleEntries(snapshot, filters = {}) {
  const service = filters.service && filters.service !== 'all' ? filters.service : undefined;
  const resource = filters.resource && filters.resource !== 'all' ? filters.resource : undefined;
  const query = String(filters.query ?? '').trim().toLocaleLowerCase();
  const services = Object.values(snapshot?.services ?? {});
  return services
    .filter((candidate) => !service || candidate.id === service)
    .flatMap((candidate) => candidate.entries ?? [])
    .filter((entry) => !entry.internal)
    .filter((entry) => !resource || entry.resource === resource)
    .filter((entry) => {
      if (!query) return true;
      return [entry.key, entry.name, entry.resource, entry.contentType]
        .filter(Boolean)
        .some((value) => String(value).toLocaleLowerCase().includes(query));
    });
}

export function getServiceCards(snapshot) {
  return Object.values(snapshot?.services ?? {})
    .map((service) => {
      const entries = (service.entries ?? []).filter((entry) => !entry.internal);
      return {
        id: service.id,
        label: service.label,
        entryCount: entries.length,
        resourceCount: new Set(entries.map((entry) => entry.resource)).size,
        totalBytes: entries.reduce((sum, entry) => sum + Number(entry.size || 0), 0),
      };
    })
    .filter((card) => card.entryCount > 0);
}

export function formatBytes(value) {
  const bytes = Number(value);
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const amount = bytes / 1024 ** exponent;
  const precision = amount >= 10 || Number.isInteger(amount) ? 0 : 1;
  return `${amount.toFixed(precision)} ${units[exponent]}`;
}

export function formatDate(value) {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp) || timestamp <= 0) return 'Unknown';
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(timestamp);
}

export function getEntrySubtitle(entry) {
  const values = [entry.resource, entry.contentType, formatBytes(entry.size)];
  return values.filter(Boolean).join(' · ');
}
