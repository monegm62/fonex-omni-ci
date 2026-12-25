# Fonex Omni

Self-hosted, white-label omnichannel customer-engagement platform (WhatsApp, Messenger, Instagram,
Facebook/Instagram comments, web chat, email, voice/CTI with Asterisk), with a supervisor realtime
monitor, ticketing, embedded analytics, agentic AI (agents, knowledge base, skills, MCP, custom tools),
automation studio and WhatsApp campaigns. Built on top of Chatwoot (MIT parts only).

**Status:** see [`docs/STATUS.md`](docs/STATUS.md) for what is done and what is left.

## Start here
| File | What |
|---|---|
| [`GEMINI.md`](GEMINI.md) | Instructions for the AI builder (also `AGENTS.md`) |
| [`docs/spec/01-SPEC-SCREEN-BY-SCREEN.md`](docs/spec/01-SPEC-SCREEN-BY-SCREEN.md) | Every screen, field and button + design system |
| [`docs/spec/02-BUILD-PLAN.md`](docs/spec/02-BUILD-PLAN.md) | Architecture decisions, data model, phases 0–13 with acceptance criteria |
| [`docs/spec/04-REVIEW-CHECKLIST.md`](docs/spec/04-REVIEW-CHECKLIST.md) | Review gates per phase |
| [`docs/reference-screens/`](docs/reference-screens/) | 59 reference screenshots |
| [`docs/research/`](docs/research/) | Analysis of the reference product and open-source alternatives |

## Workflow
1. Builder works on **one phase at a time** (`CURRENT PHASE` in `GEMINI.md`).
2. At the end of a phase: `docs/phase-N-report.md` + side-by-side screenshots in `docs/phase-N/compare/`.
3. Reviewer writes `docs/phase-N-review.md`. Next phase starts only after approval.

## الطريقة (بالعربي)
افتح الريبو في Gemini CLI (`gemini` جوه فولدر الريبو) أو ارفعه لـGemini — هيقرا `GEMINI.md` تلقائياً.
غيّر `CURRENT PHASE` في `GEMINI.md` لكل مرحلة، ولما يخلّص ابعت الريبو لـClaude يراجع.

> ⚠️ Private repository — the reference screenshots contain real customer data.
