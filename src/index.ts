/**
 * @scoova/geofences
 *
 * Standalone client for Scoova's geofences API at
 * `https://api.scoo-va.info/api/v1/geofences/*`.
 *
 * Stored named polygons plus point-in-polygon containment checks. Useful for
 * service-area gating, no-parking zones, depot perimeters, school zones,
 * congestion zones — anything where a location needs to be tested against a
 * set of regions.
 *
 *     import { GeofencesClient } from '@scoova/geofences';
 *
 *     const client = new GeofencesClient({ apiKey: process.env.SCOOVA_API_KEY });
 *     const all = await client.list();
 *     const { inside } = await client.check(40.748, -73.985);
 */

/** GeoJSON Polygon geometry. */
export interface PolygonGeometry {
  type: 'Polygon';
  /** Outer ring + optional holes. Each ring is an array of [lon, lat] pairs. */
  coordinates: number[][][];
}

/** GeoJSON MultiPolygon geometry. */
export interface MultiPolygonGeometry {
  type: 'MultiPolygon';
  /** Array of polygons; each polygon is an array of rings of [lon, lat] pairs. */
  coordinates: number[][][][];
}

/** Accepted geometry shapes for a geofence. */
export type GeofenceGeometry = PolygonGeometry | MultiPolygonGeometry;

/** A stored geofence on the account. */
export interface Geofence {
  id: string;
  name: string;
  /** GeoJSON Polygon or MultiPolygon. */
  geometry: GeofenceGeometry;
  /** Unix millis. Server returns this on read; omitted on freshly-created records that haven't been re-fetched. */
  createdAt?: number;
}

/** Reference to a geofence (id + name) without the heavy geometry payload. */
export interface GeofenceRef {
  id: string;
  name: string;
}

/** Result of a containment check. */
export interface GeofenceCheckResult {
  point: { lat: number; lon: number };
  /** Every geofence on the account whose polygon contains the point. Empty if none. */
  inside: GeofenceRef[];
}

/** Payload accepted by {@link GeofencesClient.create}. */
export interface GeofenceCreateInput {
  name: string;
  geometry: GeofenceGeometry;
}

/** Server response to a create call — id + name + creation timestamp. */
export interface GeofenceCreated {
  id: string;
  name: string;
  createdAt: number;
}

/** Options for {@link GeofencesClient}. */
export interface GeofencesClientOptions {
  /** API key. Falls back to `process.env.SCOOVA_API_KEY` then `'demo'`. */
  apiKey?: string;
  /** Override the gateway URL. Defaults to `https://api.scoo-va.info/api/v1`. */
  baseUrl?: string;
  /**
   * Default locale (BCP-47, e.g. `en`, `fr`, `pt-BR`, `ar-EG`). Sent as
   * `?locale=` on every request and as `Accept-Language` on the headers.
   * Per-call options may override it.
   */
  locale?: string;
  /** Inject a custom fetch implementation (Node/edge runtimes, mocks). */
  fetch?: typeof fetch;
  /** Request timeout in ms. Defaults to 30_000. */
  timeoutMs?: number;
}

/** Thrown on any non-2xx response from the gateway. */
export class GeofencesError extends Error {
  constructor(
    message: string,
    public statusCode?: number,
    public code?: string,
  ) {
    super(message);
    this.name = 'GeofencesError';
  }
}

const DEFAULT_BASE = 'https://api.scoo-va.info/api/v1';
const DEFAULT_TIMEOUT = 30_000;

function resolveApiKey(explicit?: string): string {
  if (explicit && explicit.length > 0) return explicit;
  // Lookup at call time — handles both Node and bundled-with-define setups.
  const g = globalThis as { process?: { env?: Record<string, string | undefined> } };
  const env = g.process?.env?.SCOOVA_API_KEY;
  return env && env.length > 0 ? env : 'demo';
}

/** Per-call overrides accepted by every method. */
export interface RequestOptions {
  /** Override the client default locale for this call only. */
  locale?: string;
  /** Cancel mid-flight. */
  signal?: AbortSignal;
}

/**
 * Client for the Scoova geofences API.
 *
 * All methods are async and throw {@link GeofencesError} on non-2xx with the
 * gateway's structured `code` (e.g. `NOT_FOUND`, `KEY_RESTRICTED`).
 */
export class GeofencesClient {
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly locale?: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(opts: GeofencesClientOptions = {}) {
    this.apiKey = resolveApiKey(opts.apiKey);
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, '');
    this.locale = opts.locale;
    this.fetchImpl = opts.fetch ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT;
  }

  /** Every geofence stored on the account. */
  async list(opts?: RequestOptions): Promise<Geofence[]> {
    const env = await this.request<{ success: boolean; data: Geofence[] }>('GET', '/geofences', undefined, opts);
    return env.data ?? [];
  }

  /** Look up one by id. Throws `GeofencesError(404, 'NOT_FOUND', ...)` if missing. */
  async get(id: string, opts?: RequestOptions): Promise<Geofence> {
    if (!id) throw new GeofencesError('GeofencesClient.get: id is required');
    const env = await this.request<{ success: boolean; data: Geofence }>(
      'GET',
      `/geofences/${encodeURIComponent(id)}`,
      undefined,
      opts,
    );
    if (!env.data) throw new GeofencesError(`Geofence ${id} not found`, 404, 'NOT_FOUND');
    return env.data;
  }

  /**
   * Store a new geofence. `geometry` must be a GeoJSON Polygon or MultiPolygon.
   * Returns the created record — fetches the full geometry back from the
   * server so callers always get a complete {@link Geofence}.
   */
  async create(input: GeofenceCreateInput, opts?: RequestOptions): Promise<Geofence> {
    if (!input?.name) throw new GeofencesError('GeofencesClient.create: name is required');
    if (!input?.geometry) throw new GeofencesError('GeofencesClient.create: geometry is required');
    const env = await this.request<{ success: boolean; data: GeofenceCreated }>(
      'POST',
      '/geofences',
      input,
      opts,
    );
    if (!env.data?.id) throw new GeofencesError('create response missing id', 500);
    return this.get(env.data.id, opts);
  }

  /** Remove a geofence. No-op success if it already didn't exist. */
  async delete(id: string, opts?: RequestOptions): Promise<void> {
    if (!id) throw new GeofencesError('GeofencesClient.delete: id is required');
    await this.request<void>('DELETE', `/geofences/${encodeURIComponent(id)}`, undefined, opts);
  }

  /**
   * Returns every geofence on this account whose polygon contains the
   * supplied point. `inside` is empty if none match.
   */
  async check(lat: number, lon: number, opts?: RequestOptions): Promise<GeofenceCheckResult> {
    const env = await this.request<{ success: boolean; data: GeofenceCheckResult }>(
      'POST',
      '/geofences/check',
      { lat, lon },
      opts,
    );
    return env.data ?? { point: { lat, lon }, inside: [] };
  }

  // ─── internal ─────────────────────────────────────────────────────────

  private buildUrl(path: string, perCallLocale?: string): string {
    const locale = perCallLocale ?? this.locale;
    const sep = path.includes('?') ? '&' : '?';
    return locale
      ? `${this.baseUrl}${path}${sep}locale=${encodeURIComponent(locale)}`
      : `${this.baseUrl}${path}`;
  }

  private async request<T>(
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body: unknown,
    opts?: RequestOptions,
  ): Promise<T> {
    const url = this.buildUrl(path, opts?.locale);
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'X-API-Key': this.apiKey,
    };
    const locale = opts?.locale ?? this.locale;
    if (locale) headers['Accept-Language'] = locale;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    // If the caller passed their own signal, chain it: abort either way.
    if (opts?.signal) {
      if (opts.signal.aborted) ctrl.abort();
      else opts.signal.addEventListener('abort', () => ctrl.abort(), { once: true });
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    if (!res.ok) {
      let code: string | undefined;
      let message: string = res.statusText || 'request failed';
      try {
        const j = JSON.parse(text) as { code?: string; error?: string };
        code = j.code;
        if (j.error) message = j.error;
      } catch {
        if (text) message = text.slice(0, 200);
      }
      throw new GeofencesError(message, res.status, code);
    }

    if (!text) return undefined as unknown as T;
    try {
      return JSON.parse(text) as T;
    } catch (e) {
      throw new GeofencesError(`Invalid JSON from ${url}: ${(e as Error).message}`);
    }
  }
}

export default GeofencesClient;
