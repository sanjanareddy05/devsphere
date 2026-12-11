# DevSphere

A developer collaboration platform for real-time chat, workspaces, channels, invitations, file uploads, and email notifications.

## Architecture

```text
Frontend (React + Vite + TS, Tailwind, Zustand) :5173
  | HTTP / WebSocket
  |
  +-- Auth Service      :3001  Express, Postgres, bcrypt, JWT
  +-- API Gateway       :3000  Express, Postgres, Redis
  +-- Chat Service      :3002  Express, Socket.IO, MongoDB
  +-- File Service      :3003  Express, PostgreSQL, S3-compatible object storage
  +-- Notification Worker       Kafka, PostgreSQL, SMTP

Infrastructure:
  Postgres :5432
  MongoDB  :27017
  Redis    :6379
  Kafka    :9092 (container network), :9094 (local processes)
```

## Services

| Service | Port | Stack | Responsibility |
|---|---:|---|---|
| `auth-service` | 3001 | Express, Postgres, bcrypt, JWT | Register, login, token refresh, audit routes |
| `api-gateway` | 3000 | Express, Postgres, Redis | Workspaces, channels, invites, rate limiting |
| `chat-service` | 3002 | Express, Socket.IO, MongoDB, Redis | Real-time messaging, message history, Redis-backed scaling and presence |
| `file-service` | 3003 | Express, PostgreSQL, AWS S3 SDK | Authorized presigned uploads/downloads and metadata |
| `notification-service` | n/a | KafkaJS, PostgreSQL, Nodemailer | Persistent email delivery, retries, and dead-letter handling |
| `frontend` | 5173 | React, Vite, Tailwind, Zustand | Web UI |

## Quick Start

### Prerequisites

- Node.js v20+
- Docker Desktop

### 1. Install dependencies

```bash
npm run install:all
```

### 2. Configure local environment

On Windows PowerShell, copy the example files before running local processes:

```powershell
Copy-Item services/auth-service/.env.example services/auth-service/.env
Copy-Item services/api-gateway/.env.example services/api-gateway/.env
Copy-Item services/chat-service/.env.example services/chat-service/.env
Copy-Item services/file-service/.env.example services/file-service/.env
Copy-Item services/notification-service/.env.example services/notification-service/.env
Copy-Item frontend/.env.example frontend/.env
```

On macOS/Linux, use `cp <example> <destination>`.

Use the same `JWT_ACCESS_SECRET` in Auth, Gateway, Chat, and File. Set matching `INTERNAL_SERVICE_TOKEN` values in Gateway, Chat, and File. Configure `SMTP_*` in the notification service to deliver email; failed deliveries are retried and eventually written to its dead-letter topic. Configure the File Service's `S3_*` variables for an existing S3-compatible bucket before starting it.

### 3. Start local development

```bash
npm run dev:all
```

This starts PostgreSQL, MongoDB, Redis, and Kafka in Docker, then launches the core existing application services locally. The checked-in examples use development secrets; change them before deployment.
The development launcher also applies the Auth Service database schema before starting the application processes.

Alternatively, run dependencies only and start selected processes in separate terminals:

```bash
npm run infra:dev
npm --prefix services/auth-service run db:migrate
npm run auth
npm run gateway
npm run chat
npm run notifications
npm run frontend
```

The File Service is opt-in because it requires an S3-compatible bucket. Configure `services/file-service/.env`, then run `npm run file` in a separate terminal, or set `ENABLE_FILE_SERVICE=true` before `npm run dev:all`. Configure a reachable SMTP server if you want to test actual email delivery. For the fully containerized core stack, use:

```bash
npm run infra:up
```

Open http://localhost:5173, register, create a workspace, invite members, and start chatting.

Invite links are token based. When Kafka and SMTP are configured, the API gateway queues the invite email; otherwise the invite link is returned in the API response and shown in the UI.

## Useful Commands

```bash
npm.cmd run build:all
npm.cmd run test:all
npm.cmd run infra:down
npm.cmd run seed:demo
npm.cmd run load:test
```

On Windows PowerShell, if `npm` is blocked by the execution policy, use `npm.cmd` instead:

```powershell
npm.cmd run build:all
npm.cmd run test:all
```

`test:all` runs backend unit tests and includes opt-in PostgreSQL integration tests for concurrent refresh and invite acceptance. They are skipped unless `TEST_DATABASE_URL` points to a dedicated, migrated test database; set `TEST_DATABASE_SSL=true` when needed. Never point these tests at production data.

## Production Deployment

For server deployment using free/open-source tooling:

```bash
cp .env.production.example .env.production
docker compose --env-file .env.production -f infra/docker-compose.prod.yml up -d --build
```

In local development Compose, the file service is under the `uploads` profile; configure its S3 variables and use `--profile uploads`. In production Compose, file uploads, Kafka, and the notification worker use the `phase2` profile; configure S3, Kafka, and SMTP, set `KAFKA_BROKERS=kafka:9092`, and add `--profile phase2`.

See [DEPLOYMENT.md](DEPLOYMENT.md) for the deployment checklist and [ROADMAP.md](ROADMAP.md) for the phase plan and free-only policy.

## Key Engineering Decisions

### Auth: Two-Token Pattern

- Access token: 15 minutes, held in memory and sent as `Authorization: Bearer <token>`
- Refresh token: 7 days, stored in an `httpOnly` cookie
- Refresh tokens are SHA-256 hashed in the database
- Refresh rotation helps prevent token reuse attacks

### Workspace Creation: SQL Transaction

Creating a workspace atomically creates the workspace row and owner membership in a `BEGIN`/`COMMIT` transaction.

### Message Pagination: Cursor Based

`GET /channels/:id/messages?cursor=<opaque-cursor>&limit=30` uses a compound `createdAt`/`_id` cursor and matching sort order. Limits must be integers from 1 to 100. Clients supply `clientMessageId` when sending a message so retries do not create duplicates.

### MongoDB for Messages

Chat messages are high-write, schema-flexible, and rarely updated, so the document model fits the workload.

## API Reference

### Auth Service (`:3001`)

```text
POST /auth/register    { email, password, name }   -> 201 { user, accessToken }
POST /auth/login       { email, password }         -> 200 { user, accessToken }
POST /auth/refresh     cookie                      -> 200 { accessToken }
POST /auth/logout                                  -> 200
GET  /auth/me          Bearer token                -> 200 { user }
```

### API Gateway (`:3000`)

```text
POST   /workspaces                    create workspace
GET    /workspaces                    list my workspaces
GET    /workspaces/:id                workspace detail
POST   /workspaces/:id/invite         invite member, admin only
GET    /workspaces/:id/members        list members
POST   /workspaces/:id/channels       create channel, admin only
GET    /workspaces/:id/channels       list channels
GET    /workspaces/invites            list pending invites
POST   /workspaces/accept-invite      accept invite token
```

### Chat Service (`:3002`)

REST:

```text
GET /channels/:id/messages?cursor=<opaque-cursor>&limit=30    message history
```

WebSocket events, client to server:

```text
join_channel    { channelId }
send_message    { channelId, workspaceId, content, clientMessageId }
typing          { channelId }
stop_typing     { channelId }
add_reaction    { messageId, channelId, emoji }
```

WebSocket events, server to client:

```text
message:new      { _id, channelId, senderId, senderName, content, createdAt }
typing           { userId, userName, channelId }
stop_typing      { userId, channelId }
presence         { userId, status: "online" | "offline" }
reaction:updated { messageId, emoji, userId }
```

### File Service (`:3003`)

```text
GET  /health         service health
GET  /metrics        Prometheus-style metrics
POST /files/presign       create an authorized S3-compatible upload form (max 20 MiB)
POST /files/:id/complete  verify uploaded object and mark metadata ready
GET  /files/:id/download create a short-lived authorized download URL
```

The presign response includes a URL and form fields. Upload the file as `multipart/form-data` to that URL, then call the completion endpoint. Private channels require channel membership for file operations.
Uploads are limited to PNG, JPEG, GIF, WebP, BMP, AVIF, PDF, and UTF-8 plain text; the service checks file signatures/content before marking an upload ready. This validation is not antivirus scanning, so do not treat uploaded files as malware-free.

## Roadmap

- Chat authorization uses an authenticated Gateway contract rather than querying workspace tables directly. The services still share a PostgreSQL server/database, so full database ownership separation remains future work.
- Socket.IO rooms/events and presence use Redis, enabling multiple Chat instances that share the same Redis deployment. Channel-member removals publish Redis revocation events; channel broadcasts also revalidate recipients against Gateway authorization, with periodic reconciliation as recovery for missed events.
- Invite records and email events are committed together in the Gateway-owned PostgreSQL outbox. The Gateway dispatches events to Kafka with retry/backoff; notification delivery is idempotent by event ID for duplicate Kafka messages, while SMTP's external side effect remains at-least-once across ambiguous failures.
- Access tokens remain in memory. Refresh and logout are serialized across tabs with Web Locks or an IndexedDB transactional lease; BroadcastChannel shares refresh/logout events, with a token-free localStorage logout signal when BroadcastChannel is unavailable.
- File metadata is stored in the `file_service` schema; object bytes use S3-compatible storage.
- Phase 5: Elasticsearch full-text search and Python ML recommendations
- Phase 6: Analytics dashboard and CI hardening
