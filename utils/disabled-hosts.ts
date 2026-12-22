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

export function isHostDisabled(
  disabledHosts: readonly string[],
  hostname: string | null | undefined,
): boolean {
  const target = normalizeHost(hostname);
  if (!target) return false;
  return disabledHosts.some((entry) => normalizeHost(entry) === target);
}

export function setHostDisabled(
  disabledHosts: readonly string[],
  hostname: string,
  disabled: boolean,
): string[] {
  const normalized = normalizeDisabledHosts(disabledHosts);
  const target = normalizeHost(hostname);
  if (!target) return normalized;

  if (disabled) {
    return normalized.includes(target) ? normalized : [...normalized, target];
  }

  return normalized.filter((entry) => entry !== target);
}
