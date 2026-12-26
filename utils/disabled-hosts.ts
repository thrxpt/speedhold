export function normalizeHost(hostname: string | null | undefined): string | null {
  if (!hostname) return null;
  const normalized = hostname.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function extractHostFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  return normalizeHost(parsed.hostname);
}

export function normalizeDisabledHosts(hosts: readonly string[]): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const host of hosts) {
    const entry = normalizeHost(host);
    if (!entry || seen.has(entry)) continue;
    seen.add(entry);
    normalized.push(entry);
  }

  return normalized;
}

export function createDisabledHostSet(hosts: readonly string[]): ReadonlySet<string> {
  const set = new Set<string>();
  for (const host of hosts) {
    const entry = normalizeHost(host);
    if (entry) set.add(entry);
  }
  return set;
}

export function isHostDisabled(
  disabledHosts: ReadonlySet<string> | readonly string[],
  hostname: string | null | undefined,
): boolean {
  const target = normalizeHost(hostname);
  if (!target) return false;

  if (!Array.isArray(disabledHosts)) {
    return (disabledHosts as ReadonlySet<string>).has(target);
  }

  for (let i = 0; i < disabledHosts.length; i++) {
    const entry = disabledHosts[i];
    if (entry === target || normalizeHost(entry) === target) {
      return true;
    }
  }
  return false;
}

export function setHostDisabled(
  disabledHosts: readonly string[],
  hostname: string,
  disabled: boolean,
): string[] {
  const target = normalizeHost(hostname);
  const seen = new Set<string>();
  const normalized: string[] = [];

  for (const host of disabledHosts) {
    const entry = normalizeHost(host);
    if (!entry || seen.has(entry)) continue;
    if (!disabled && entry === target) continue;
    seen.add(entry);
    normalized.push(entry);
  }

  if (disabled && target && !seen.has(target)) {
    normalized.push(target);
  }

  return normalized;
}
