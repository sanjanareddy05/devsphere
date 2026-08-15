# DevSphere

A distributed developer collaboration platform for real-time chat, workspaces, channels, invites, and scaffolded platform services.

## Architecture

```text
Frontend (React + Vite + TS, Tailwind, Zustand) :5173
  | HTTP / WebSocket
  |
  +-- Auth Service      :3001  Express, Postgres, bcrypt, JWT
  +-- API Gateway       :3000  Express, Postgres, Redis
  +-- Chat Service      :3002  Express, Socket.IO, MongoDB
  +-- File Service      :3003  Express scaffold for future uploads
  +-- Notification Worker       Kafka consumer scaffold

Infrastructure:
  Postgres :5432
  MongoDB  :27017
  Redis    :6379
```

## Services

| Service | Port | Stack | Responsibility |
|---|---:|---|---|
| `auth-service` | 3001 | Express, Postgres, bcrypt, JWT | Register, login, token refresh, audit routes |
| `api-gateway` | 3000 | Express, Postgres, Redis | Workspaces, channels, invites, rate limiting |
| `chat-service` | 3002 | Express, Socket.IO, MongoDB, Postgres | Real-time messaging, message history, channel authorization |
| `file-service` | 3003 | Express, Helmet | Health/metrics plus scaffolded upload endpoint |
| `notification-service` | n/a | KafkaJS | Kafka-backed notification worker scaffold |
| `frontend` | 5173 | React, Vite, Tailwind, Zustand | Web UI |

## Quick Start

### Prerequisites

- Node.js v20+
- Docker Desktop

### 1. Install dependencies

```bash
npm run install:all
```

### 2. Start infrastructure

```bash
npm run infra:up
```

This starts Postgres, MongoDB, Redis, and the Dockerized app services defined in `infra/docker-compose.yml`.

### 3. Set up environment variables for local dev scripts

```bash
cp services/auth-service/.env.example services/auth-service/.env
cp services/api-gateway/.env.example services/api-gateway/.env
cp services/chat-service/.env.example services/chat-service/.env
cp frontend/.env.example frontend/.env
```

The checked-in examples use local ports and development secrets. Change secrets before any real deployment.

### 4. Run database migrations

```bash
cd services/auth-service
npm run db:migrate
```

The default migration URL is `postgresql://devsphere:devsphere@localhost:5432/devsphere`.

### 5. Start local development services

The fastest way to launch the full stack locally is:

```bash
npm run dev:all
```

This starts the auth, gateway, chat, file, notification, and frontend processes together so the UI can be exercised immediately.

If you prefer separate terminals, run:

```bash
npm run auth
npm run gateway
npm run chat
npm run frontend
```

Open http://localhost:5173, register, create a workspace, invite members, and start chatting.

Invite links are token based. If SMTP is configured, the API gateway attempts to send the invite email; otherwise the invite link is returned in the API response and shown in the UI.

## Useful Commands

```bash
npm run build:all
npm run test:all
npm run infra:down
npm run seed:demo
npm run load:test
```

On Windows PowerShell, if `npm` is blocked by the execution policy, use `npm.cmd` instead:

```powershell
npm.cmd run build:all
npm.cmd run test:all
```

## Production Deployment

For server deployment using free/open-source tooling:

```bash
cp .env.production.example .env.production
docker compose --env-file .env.production -f infra/docker-compose.prod.yml up -d --build
```

See [DEPLOYMENT.md](DEPLOYMENT.md) for the deployment checklist and [ROADMAP.md](ROADMAP.md) for the phase plan and free-only policy.

## Key Engineering Decisions

### Auth: Two-Token Pattern

- Access token: 15 minutes, sent as `Authorization: Bearer <token>`
- Refresh token: 7 days, stored in an `httpOnly` cookie
- Refresh tokens are SHA-256 hashed in the database
- Refresh rotation helps prevent token reuse attacks

### Workspace Creation: SQL Transaction

Creating a workspace atomically creates the workspace row and owner membership in a `BEGIN`/`COMMIT` transaction.

### Message Pagination: Cursor Based

`GET /channels/:id/messages?cursor=<lastId>&limit=30` returns messages older than the cursor ID, avoiding offset pagination drift as new messages arrive.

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
GET /channels/:id/messages?cursor=<id>&limit=30    message history
```

WebSocket events, client to server:

```text
join_channel    { channelId }
send_message    { channelId, workspaceId, content }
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
POST /files/presign  returns 501 until object storage is configured
```

## Roadmap

- Phase 2: Redis presence, rate-limit store, Socket.IO horizontal scaling, object-storage-backed uploads
- Phase 3: Kafka async notifications with email and in-app delivery providers
- Phase 4: Collaborative documents with Yjs CRDT
- Phase 5: Elasticsearch full-text search and Python ML recommendations
- Phase 6: Analytics dashboard, CI hardening, cloud deployment
