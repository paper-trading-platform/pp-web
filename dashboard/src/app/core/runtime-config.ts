import { Injectable, signal } from '@angular/core';

/**
 * What the image tells the app at run time (written by nginx as /config.json from its environment, docs/wp/E11.10.md). It holds
 * addresses only: never a token, a ticket or a secret.
 */
export interface RuntimeConfig {
  /** Where the stream gateway is (an absolute http(s) origin), or null when the stream is not available. */
  streamBaseUrl: string | null;
}

const DISABLED: RuntimeConfig = { streamBaseUrl: null };

/** Accepts only an absolute http or https origin: no credentials, path, query or fragment. Anything else disables the stream. */
export function parseRuntimeConfig(raw: unknown): RuntimeConfig {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return DISABLED;
  const value = (raw as Record<string, unknown>)['streamBaseUrl'];
  if (typeof value !== 'string' || value === '') return DISABLED;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return DISABLED; // relative or without a scheme
  }
  const plainOrigin =
    (url.protocol === 'http:' || url.protocol === 'https:') &&
    url.username === '' &&
    url.password === '' &&
    (url.pathname === '/' || url.pathname === '') &&
    url.search === '' &&
    url.hash === '';
  return plainOrigin ? { streamBaseUrl: url.origin } : DISABLED;
}

/** Fetches /config.json. It never fails: a missing or broken file means "no stream", and the rest of the app works. */
export async function loadRuntimeConfig(fetchFn: typeof fetch = fetch): Promise<RuntimeConfig> {
  try {
    const response = await fetchFn('/config.json', { cache: 'no-store' });
    if (!response.ok) return DISABLED;
    return parseRuntimeConfig(await response.json());
  } catch {
    return DISABLED;
  }
}

@Injectable({ providedIn: 'root' })
export class RuntimeConfigService {
  private readonly value = signal<RuntimeConfig>(DISABLED);
  readonly config = this.value.asReadonly();

  async load(): Promise<void> {
    this.value.set(await loadRuntimeConfig());
  }
}
