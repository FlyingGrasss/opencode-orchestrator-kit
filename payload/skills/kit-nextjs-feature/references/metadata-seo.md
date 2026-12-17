# Metadata and SEO Contract

Next.js metadata APIs and file conventions are version-sensitive. Before implementing them, inspect `package.json` and read the relevant installed documentation under `node_modules/next/dist/docs/`, including deprecations. If dependencies are unavailable, do not guess the convention.

## Build a route inventory

Classify every route before choosing metadata:

| Route class | Typical discoverability |
| --- | --- |
| Public canonical content | Indexable; eligible for sitemap and structured data |
| Public duplicate/filter/search state | Usually canonicalized or `noindex`, based on product intent |
| Private or tenant-restricted | Authenticated and excluded from indexing |
| Dynamic published content | Indexable only while published; metadata comes from durable content |
| Preview, callback, error, success, or other terminal route | Usually `noindex` and omitted from sitemap |

For each route record the title/description source, actual URL, canonical URL, robots policy, sitemap inclusion, social image, JSON-LD type, and invalidation triggers.

## Canonical URLs and custom domains

The canonical URL, browser-visible route, redirects, and sitemap entry must agree. Do not canonicalize content to a URL that does not serve that content. Normalize query parameters and trailing-slash policy intentionally.

For custom domains or host-based tenants, resolve absolute URLs from validated domain ownership stored on the server. Do not trust an arbitrary request `Host` or forwarded-host header as the canonical origin. Domain changes must invalidate metadata, sitemap/feed output, redirects, and any absolute URLs embedded in structured data.

## `noindex`, robots, and sitemaps

Use authentication and authorization to protect data; `noindex` and `robots.txt` are discoverability controls, not security controls. Apply `noindex` to previews, private/terminal pages that can render publicly, unpublished content, and intentional duplicate states as appropriate.

Robots rules should reflect crawl policy without revealing sensitive route inventories. Sitemaps contain only canonical, indexable URLs that currently exist. Split large or domain-specific sitemaps when needed, and keep alternate locales/domains internally consistent.

## Real modification times

Set `lastModified` from a durable timestamp that reflects a meaningful public-content change. Do not use request time, deployment time, or sitemap generation time. Draft autosaves should not change the public timestamp; publication, material published edits, unpublication, and published revision restoration should.

## Safe JSON-LD

Build structured data from validated server values and serialize it with a script-safe JSON serializer. It must prevent `</script` breakouts and escape characters that alter HTML parsing. Do not interpolate untrusted strings into a script tag, and do not expose private fields merely because the same record supplies page content.

Validate that URLs, dates, entity types, and required properties describe visible page content. Structured data is not a substitute for semantic HTML.

## Publishing and rename invalidation

Treat publication state and route identity as one invalidation graph. Publish, unpublish, slug/title changes, canonical changes, custom-domain changes, redirects, and published revision restores may require invalidating:

- the old and new page paths
- parent listings and navigation
- metadata and social images
- sitemap and feed output
- JSON-LD or tagged data caches
- redirects from prior slugs

Flush pending draft saves before publishing a specific saved version. Preserve redirects or deliberate removals for renamed public URLs, and verify that the old URL, new canonical, sitemap, and search directives reach a consistent state.
