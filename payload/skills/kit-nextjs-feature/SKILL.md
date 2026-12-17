---
name: kit-nextjs-feature
description: Plan, implement, or review a Next.js feature using the APIs and conventions of the version installed in the target project. Use for pages, layouts, route handlers, server actions, rendering boundaries, metadata, and framework data fetching.
---

# Next.js Feature Workflow

Use this workflow whenever a task depends on Next.js behavior.

## 1. Establish the Actual Version

- Inspect `package.json`, the pnpm lockfile, and existing app structure.
- Locate the relevant documents under `node_modules/next/dist/docs/`.
- Search those local documents for every framework API or convention the change depends on.
- Read deprecation or migration notes before editing code.
- If dependencies are not installed, state that local docs cannot yet be inspected. Do not invent a path or silently fall back to old conventions.

## 2. Map the Existing Feature

- Find the route, layout, loading boundary, error boundary, data access module, and nearby tests.
- Inspect `proxy.ts` and any legacy `middleware.ts`, including matcher exclusions and implicit bypasses for assets, metadata files, route handlers, rewrites, and alternate hosts. Verify that authentication, tenant resolution, localization, and headers still apply to every intended route.
- Identify established naming, response, validation, and component patterns.
- Determine whether the feature is static, request-specific, user-specific, or mutation-driven.
- Classify every cached payload as public, tenant-scoped, user-scoped, or viewer-specific. Do not place authorization decisions, secrets, or sensitive personal data in persistent or shared caches.
- Enumerate every mutation that can make each cached result stale, including create, update, delete, publish, unpublish, rename, ownership or membership changes, and external callbacks.

### Rendering decision

For each route, record one intended rendering contract before implementation:

- **SSG with on-demand invalidation:** public output is computed during the build, remains statically rendered, and is invalidated explicitly by the owned mutation that changes its source data.
- **Dynamic:** output depends on the current request, viewer, authorization, or genuinely live data.
- **Client enhancement:** browser-only interaction is isolated from a static page shell.

Default public, canonical pages to SSG with on-demand invalidation. Never choose time-based ISR when the application owns the writes. After an owned API route or server action commits a mutation to the source of truth, its invalidation plan must revalidate every affected page and related listing, metadata, sitemap, feed, redirect, and structured-data result. A route with a dynamic segment can still be static: generate the known public params with the installed Next.js convention and choose the unknown-param behavior intentionally. For a finite set where unknown paths must not be generated on demand, use the installed equivalent of `dynamicParams = false`. A static guard such as `dynamic = 'force-static'` is useful only after auditing the whole route tree; it does not make request-dependent code safe. Inspect every parent layout because a request-time API or uncached value in a parent can change the rendering behavior of all descendants.

Before accepting a route as dynamic, audit the page, layouts, metadata, and data helpers for request cookies, headers, request-derived search state, uncached or `no-store` reads, zero revalidation, viewer-specific fields, and live values. Dynamic rendering is reserved for shared paths whose output differs by viewer, such as `/profile`, and low-traffic private or operational routes, such as `/admin`, plus genuinely request-specific data. For a `/profile`-style route, keep the shell and skeleton nearly identical across viewers, then use owner-scoped browser and Redis caches for safe data without caching authorization decisions or sensitive personal data.

An interactive public form can remain static. Keep profile autofill, duplicate-submission checks, and other viewer-specific behavior in a client subtree or authenticated client API call so the public form HTML can still be generated for every known public param.

If data can be changed outside an owned API/write path, document the exception explicitly. When the application's datastore is the single source of truth and all writes pass through owned boundaries, do not add a time-based ISR fallback. If an API mutation creates a new public path that was not in the last build, trigger the project's rebuild/static-generation workflow or document an intentionally approved alternative; do not silently depend on first-request generation.

## 3. Design Boundaries

- Default to Server Components.
- Place `"use client"` at the smallest boundary that requires state, effects, browser APIs, or client-only packages.
- Keep database, Redis, credentials, privileged SDKs, and authorization in server-only modules.
- Validate untrusted input at the first trusted boundary.
- Keep domain logic independent from request/response objects where practical.
- Start independent asynchronous work concurrently and avoid nested request waterfalls.

Before implementing, be able to explain:

1. Where data is fetched.
2. Why each Client Component must be client-side.
3. Which cache owns each result and how it becomes stale.
4. Where authentication, authorization, and validation occur.
5. What users see during loading, empty, error, and success states.
6. Which route mutations invalidate data, metadata, redirects, sitemap entries, and any tagged or path cache.

## 4. Map Metadata and Discoverability

For the full contract, read `references/metadata-seo.md`.

Create a route inventory before changing metadata. Classify each route as:

- public and indexable
- public but intentionally `noindex`
- private or tenant-restricted
- dynamic content whose metadata depends on stored state
- terminal or utility routes such as sign-in callbacks, error states, previews, and completion pages

For each route, decide its title/description source, canonical URL, robots policy, sitemap inclusion, structured data, social image, and invalidation triggers.

- Keep the canonical URL, browser-visible actual route, redirects, and sitemap URL in agreement. Do not canonicalize a route to a URL users cannot actually reach as that content.
- Account for custom domains and host-based tenancy when constructing absolute URLs. Never let an untrusted request host define a canonical origin without validation.
- Exclude private, preview, terminal, and other non-search destinations from indexing as appropriate; use authentication as the security boundary, not `noindex` or `robots.txt`.
- Include only canonical, indexable URLs in sitemaps and use a true content modification timestamp for `lastModified`, not the request/build time.
- Serialize JSON-LD with a script-safe serializer that prevents `</script` breakouts and escapes characters that can change HTML parsing. Do not concatenate untrusted JSON into script markup.
- Treat publish, unpublish, rename/slug changes, canonical changes, custom-domain changes, and revision restoration as metadata mutations. Invalidate affected pages, redirects, sitemap output, feeds, and structured-data caches together.

## 5. Implement Against Local Documentation

- Use the exact signatures and file conventions from the installed documentation.
- Before reading or buffering a request body, verify the installed Next.js and deployment-runtime documentation for body-size, streaming, timeout, and memory limits. Enforce an application limit and reject oversized payloads early; do not assume Node and Edge runtimes behave alike.
- Prefer existing project utilities over introducing wrappers.
- Keep framework-specific code thin around domain operations.
- Add or update `loading`, error, and not-found behavior only where the route needs it.
- Avoid suppressing dynamic/static rendering issues; choose the behavior intentionally.

## 6. Verify

- Run the most targeted relevant test.
- For TypeScript changes, prefer `pnpm exec tsc --noEmit` when no narrower check exists.
- Do not run a production build unless requested or genuinely needed to verify framework compilation.
- Summarize the local docs consulted and any version-sensitive decision in the final response.

For routes intended to be SSG, development mode is not evidence of static generation. When rendering behavior matters, use the installed Next.js production-build guidance and inspect the build's prerendering result, then exercise the route with the production server. Verify that generated pages contain the intended content and metadata, that dynamic params are covered, and that each publication or edit mutation invalidates the route and related discoverability outputs.
