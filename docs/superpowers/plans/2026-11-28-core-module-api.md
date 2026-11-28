# CORE Module API Implementation Plan

> **For agentic workers:** Implement the tasks in this worktree in order; leave changes uncommitted as requested.

**Goal:** Optional product modules extend CORE without changing custodial defaults or selecting product mode process-wide.

**Architecture:** Discover `premium/*/module.js` manifests into a CORE registry. Resolve hooks from tenant entitlements; share the product-mode decision across public metadata, HTTP and chat money gates. Discover optional client manifests at build time and register providers, route groups, navigation predicates, feature prefixes and dictionaries before rendering.

**Tech Stack:** Express, Socket.IO, React, Vite, node:test.

**Spec:** T1.2 owner requirements and T1.1 hook contracts §3.1.

## Global Constraints

- No NC implementation or profile fields in CORE; no edits to the private repository.
- Default to custodial without an entitled installed product module, including single mode.
- Preserve existing authentication, tenant isolation and legacy premium loading.
- No commits; run the full isolated suite, client build and repository checks, then purge the test environment.

## Review Focus

- Absent modules must cause no tenant database lookups or optional client imports.
- Installed but unentitled modules must not expose tenant routes or alter mode.
- Disabled prefixes match whole path segments, never similarly named routes.
- Raw callback bodies reach module parsers before global parsers, with tenant context.
- Job startup failures unwind started jobs; shutdown attempts every stop.

### Task 1: Server registry and integration

- [ ] Add manifest discovery, entitled provider chain, HTTP/socket gates, router mounts and job lifecycle in `server/src/extensions/`.
- [ ] Integrate raw mounts after tenant resolution and before parsers; mount normal routes next to the admin allowlist; merge authenticated profile routes before CORE defaults.
- [ ] Publish product mode from `/api/modules`; guard chat money services and preserve socket error codes; start/stop extension jobs at boot/shutdown.
- [ ] Test fake discovery, tenant isolation/defaults, metadata, HTTP/socket refusal, raw-body ordering, profile routes and job cleanup.

### Task 2: Client hooks and custodial UI

- [ ] Port feature-prefix visibility helpers, store and gates; gate existing admin consumers, navigation and direct routes.
- [ ] Add optional manifest discovery, provider wrapping, route groups outside Layout with optional chrome suppression, and dictionary registration preserving lazy locales.
- [ ] Test fail-open/hide rules, predicates, empty and populated registries, provider order and lazy dictionary merges.

### Task 3: Documentation and verification

- [ ] Write the current API contract in `docs/product/` and link from `docs/README.md`; add a Turkish unreleased changelog entry.
- [ ] Run the requested isolated full suite, Vite build, leak scan, tenancy lint and changelog check; inspect the diff and purge the test environment.
