# DevSphere Roadmap

This roadmap is designed around free/open-source infrastructure first.

## Phase 1

- Authentication: implemented with JWT access tokens, httpOnly refresh cookies, refresh rotation, and password validation.
- Workspace flows: create workspaces, channels, invites, and accept invite links.
- Chat polish: real-time messaging, pagination, reactions, typing, presence, and channel access checks.
- Error handling: structured JSON errors across core services.
- Tests: focused Node test runner coverage for auth schemas, RBAC, and chat authorization.

## Phase 2

- Kafka notification service: scaffolded with KafkaJS and optional Docker Compose profile.
- File service: scaffolded with health and upload endpoint placeholder.
- Audit logs: implemented in Postgres for auth/workspace events.
- RBAC: implemented for workspace admin/member checks.

## Phase 3

- GitHub integration: planned for OAuth/App integration using free GitHub APIs.
- AI assistant: planned as local-first or user-provided-key only; no paid API is required by default.
- Activity feed: planned from audit and domain events.

## Phase 4

- Prometheus + Grafana: scaffolded with free OSS containers.
- OpenTelemetry tracing: planned with the OpenTelemetry JS SDK and collector.
- Kubernetes deployment: starter manifests added under `infra/k8s`.
- CI/CD: GitHub Actions workflow added for build/test/compose validation.

## Free-Only Policy

Avoid paid managed services by default. Prefer Docker Compose, self-hosted databases, GitHub Actions free tier, Prometheus, Grafana OSS, Kafka, and local models or user-provided API keys.
