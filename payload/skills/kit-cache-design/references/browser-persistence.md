# Browser Persistence Contract

Browser storage is a cache and convenience layer, not a trust boundary or primary database.

## Classify before storing

Classify each value as public, tenant-scoped, user-scoped, viewer-specific, secret, authorization-sensitive, personal, or disposable UI state. Also document its owner, lifetime, source of truth, invalidation events, and whether another tab may update it.

Do not persist secrets, session credentials, authorization decisions, payment data, sensitive personal data, or server-only records. Avoid storing sensitive drafts. Prefer server-side encrypted drafts with access control; when that is unavailable, keep them in memory or offer an explicit user-controlled export rather than silent durable storage.

## Use a versioned envelope

Store a namespaced record rather than a bare value:

```json
{
  "version": 2,
  "owner": "tenant-or-user-scope",
  "createdAt": "2026-09-05T10:00:00Z",
  "expiresAt": "2026-09-12T10:00:00Z",
  "data": {}
}
```

Include the product, environment, feature, schema version, and owner scope in the key. Never put raw secrets or personal details in key names.

## Read defensively

Treat storage as untrusted input:

1. Catch access and quota errors.
2. Parse JSON inside error handling.
3. Validate the complete envelope and payload shape.
4. Reject unknown versions unless a tested migration exists.
5. Verify owner/tenant/locale scope against the active session.
6. Remove expired or invalid entries and fall back to the source of truth.

A successful parse does not make data current or authorized. Revalidate server-owned facts where correctness matters.

## Expiry and invalidation

Choose a finite expiry based on the cost of staleness. Remove entries on logout, account or tenant switch, permission changes, locale changes when copy is cached, schema retirement, and server mutations that make the value stale. Clear identity-scoped values before rendering a different account's shell.

Delete only owned, namespaced keys. Never call `localStorage.clear()` or `sessionStorage.clear()` because it destroys unrelated application and integration state. Maintain a small key registry or iterate only over a unique prefix when old versions need cleanup.

## Cross-tab behavior

Use the storage event or a broadcast channel to notify other tabs of updates, invalidation, logout, and owner changes. Include a revision or timestamp and define conflict behavior; do not assume event delivery or ordering is perfect. Re-read and validate the current record after a notification rather than trusting message payloads.

For editable drafts, browser persistence does not solve concurrency. Use server-side versions or ETags, reject stale writes, and surface conflicts without overwrite.

## Practical review checklist

- Is persistence actually needed, or would memory/session state suffice?
- Is the payload allowed, scoped, versioned, validated, and expiring?
- Can account, tenant, or locale changes expose stale data?
- Are cross-tab updates and logout propagated?
- Are old keys removed without broad storage clearing?
- Is there a safer server-side alternative for drafts or personal data?
