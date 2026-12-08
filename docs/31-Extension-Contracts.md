# 31 · Extension Contracts

Status: **contracts v1 defined on 2026-12-08** (docs/29 Stage 7). Built-in code is checked against them in CI. Third-party code does not run yet: it waits for a sandbox (docs/29 §14.3).

This document is for engineers who build or review a CreatorFlow extension: an AI provider, a social platform, a skill, a tool or a content source. The types live in `packages/shared/src/contracts.ts`; this page explains the rules around them.

---

## 1. The five extension points

| Contract | What it adds | Current version | Built-in examples |
|---|---|---|---|
| `provider` | An AI vendor behind the gateway: text, image, video, speech, transcribe, stock, embed, vision | 1.3.0 (1.3: `lora`, `i2v`, `audio`, `band` features, docs/34) | Gemini, Groq, Kokoro, Pexels |
| `social` | A publishing platform: connect, upload, publish, find a lost post, metrics | 1.1.0 | YouTube, Instagram, Facebook, Threads |
| `skill` | A versioned prompt with evals (Agent Skills `SKILL.md` plus a typed sidecar) | 1.1.0 | script-writer, storyboard, fact-check |
| `tool` | An action that agents and MCP clients can call, bound to one policy action | 1.0.0 | `create_project`, `start_run` |
| `source` | A content-intelligence source: resolve, fetch new items, cite | 1.0.0 | RSS, web page, YouTube channel |

---

## 2. The manifest

Every extension ships `creatorflow.extension.json`. `checkManifest()` validates it.

```json
{
  "id": "acme/kling-video",
  "name": "Kling video",
  "version": "0.3.1",
  "contract": "provider",
  "contractVersion": "1.1.0",
  "publisher": "Acme Labs",
  "licence": { "spdx": "proprietary", "commercialUse": true },
  "egress": ["api.klingai.com"],
  "secrets": ["apiKey"]
}
```

- `egress` lists every host the extension calls. The sandbox will allow only these.
- `secrets` names what the workspace must provide. Secrets are stored encrypted and never shown again.
- A `provider` whose licence forbids commercial use is refused for production routes. It can still run in the simulation lab.

---

## 3. Versioning rules

The rules follow Activepieces-style semver. `compatibleWith(host, built)` applies them.

- **Major:** must match. A breaking change to a contract is a new major.
- **Minor:** the host's minor must be **at least** the extension's. Within a major, the host only **adds optional members**, so an extension built for 1.1 runs on a 1.3 host, but not on a 1.0 host.
- **Patch:** never matters.
- **Prereleases** (`1.2.0-beta.1`) run only on exactly that host version.
- **Deprecation:** when a new major ships, the previous major keeps working for `DEPRECATION_DAYS` (180 days). `HOST_CONTRACTS[kind].supported` lists the majors this build still runs.

**Changing a contract in this repo:**
1. Adding an optional member: bump the minor in `HOST_CONTRACTS`, and mark the member `@since x.y` in the type.
2. Anything else (a new required member, a changed type, a removed member): add a `V2` interface next to `V1`, keep `V1` in `supported` for the deprecation window, and note it in the Progress Log.

---

## 4. Rules each contract enforces

**Provider adapter**
- Declares its `operations` with features (reference images, languages, aspect ratios, max duration) and limits. The router matches requests on features, not just capability.
- Returns billed `units`. The gateway turns them into USD for estimates, budget holds and `ai_usage`.
- Throws one of the `ProviderErrorCode`s so the gateway knows whether to fall back, retry or stop.
- Honours the `AbortSignal`: the watchdog, a run stop or the budget can cancel a call.

**Social connector**
- Start, upload and publish are separate calls. The host stores the handle between them, so a crash never posts twice.
- `findByTag` finds a post whose publish answer was lost, using the hidden tag in the caption.
- Uploads only the approved master render. The host checks the approval again just before upload.
- Sets the platform's AI-generated-content label when `synthetic` is true.

**Skill package**
- The sidecar must have at least one eval. CI runs every eval against the simulated model.
- `version` is `name@major`. A new major changes the run pin and the step's input hash, so cached outputs are not reused across it.
- A skill only receives the `contextProviders` it declares. Anything else is withheld, and the step records what it used.

**Tool**
- Binds to exactly one policy action (docs/29 §5.1). Its API-key scope and MCP hints come from the policy table, not from the tool.
- Tools for human-only actions (approve, QC override, fact override) are refused at registration.
- Write tools accept an `idempotencyKey`. Long-running tools return a task id.

**Source connector**
- All network goes through the host's `ctx.fetch`: SSRF-safe, robots.txt-aware and rate-limited. A connector never opens sockets itself.
- Returns plain text with a stable `externalId` for dedupe, and optional `rights` text shown next to citations.

---

## 5. What is checked today

`apps/backend/test/stage7-contracts.spec.ts` checks the built-in code against the contracts:
- the semver and manifest rules;
- every built-in skill as a valid `skill@1` sidecar, with at least one eval;
- every MCP tool bound to a known, non-human-only policy action, with a closed input schema;
- every built-in social platform adapter implementing each social connector member.

Built-in providers and source kinds predate the contracts and are not yet wrapped as `ProviderAdapterV1` / `SourceConnectorV1`. They move over when the sandbox arrives, so the first outside extension and the built-ins use one interface.

---

## 6. Not yet

- Loading third-party code. That needs a sandbox (process or WASM isolation, egress allow-list, CPU and memory caps).
- A marketplace or listing UI (docs/29 §14: don't build one).
- Signing extension packages.
