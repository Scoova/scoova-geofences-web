# Changelog

All notable changes to `@scoova/geofences` are documented here.

## 1.0.0 — 2026-05-25

Initial release.

- `GeofencesClient` — `list`, `get`, `create`, `delete`, `check`
- `GeofencesError` with `statusCode` + structured gateway `code`
- Locale support via `?locale=` and `Accept-Language`
- API key from `apiKey` option, falling back to `SCOOVA_API_KEY` env, falling back to `'demo'`
- Per-call `RequestOptions` (`locale`, `signal`) for per-request overrides + cancellation
- ESM + CJS + `.d.ts` builds via tsup
