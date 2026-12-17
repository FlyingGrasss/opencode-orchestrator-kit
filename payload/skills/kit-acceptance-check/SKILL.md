---
name: kit-acceptance-check
description: "Run the user's acceptance checklist before declaring a project done, before a client handover, or when reviewing a finished feature. Load only when work is being called complete."
---

# Acceptance check

The checklist is a Markdown file, usually named `acceptance-checklist.md`. Use the path supplied
by the user or project first; do not assume a fixed location. If no path is supplied, look for
`acceptance-checklist.md` at the project root or in the project's docs, and use the newest match
if several exist. If none is found, say so once and continue without it.

A typical checklist has ten sections: build gates, routes/content, forms/data, auth, real phone,
SEO/performance, security, architecture, evidence, handover.

Rules:

- Do not paste the checklist into a reply. Run it and report only the failing and untested items.
- A section that cannot be tested (no preview, no phone) is reported as untested, not passed.
- Security and architecture are not optional; they come from real findings.
