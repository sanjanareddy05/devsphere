# Zero-Cost Public Deployment

This guide deploys the core DevSphere demo with no paid plan, domain, or SSL certificate: the frontend proxy, Auth Service, API Gateway, and Chat Service. File upload and notification delivery are implemented in the existing services, but are optional in this zero-cost deployment because they require S3-compatible storage, a Kafka broker, and an SMTP provider.

## Selected Free Services

| Component | Service | Reason |
| --- | --- | --- |
| Frontend plus same-origin proxy | Render Free Web Service | Serves the Vite build, HTTPS, and proxy routes. |
| Auth, Gateway, Chat | Render Free Web Services | Docker support and persistent WebSocket support. |
| PostgreSQL | Neon Free | Managed Postgres for intermittent demos. |
| MongoDB | MongoDB Atlas Free | Managed 512 MB MongoDB cluster. |
| Redis | Upstash Redis Free | Redis-compatible TLS endpoint for rate limiting. |
| Object storage (optional) | Any S3-compatible provider | Required only when enabling the existing File Service. |
| Kafka and SMTP (optional) | External providers | Required only when enabling notification delivery. |

The Render frontend uses nginx to proxy `/auth`, `/api`, `/channels`, and `/socket.io` to separate services. The browser therefore has one HTTPS origin, which preserves the httpOnly refresh cookie with `SameSite=Strict`.

## Honest Free-Tier Limits

- Render Free services sleep after 15 minutes without incoming HTTP or WebSocket activity. Wake-up can take about one minute, services can restart, disks are ephemeral, and the workspace has 750 included instance-hours each month across Free services.
- Neon Free has 0.5 GB storage and 100 CU-hours per project each month; idle compute sleeps.
- Atlas Free has 512 MB shared storage/compute and limited throughput. It can pause after a long idle period.
- Upstash Free has 256 MB, 500K monthly commands, and 10 GB monthly bandwidth. Keep it on Free; do not enable pay-as-you-go for this zero-cost setup.
- This is a public portfolio demo, not high-availability production infrastructure.

## Accounts and Data Stores

1. Push this repository to GitHub. Do not commit `.env` files.
2. Create Free accounts on Render, Neon, MongoDB Atlas, and Upstash. Confirm each dashboard displays its Free plan before creating a resource.
3. In Neon, create a Free database, copy its connection string with `sslmode=require`, and use it as `DATABASE_URL` with `DATABASE_SSL=true`.
4. In Atlas, create an M0 Free cluster and a least-privilege database user. Copy the Node.js `mongodb+srv://...` URI, adding the `devsphere` database name. Configure Network Access for Render. Without fixed outbound IPs, a demo may need `0.0.0.0/0`; use a strong password.
5. In Upstash, create a Free Redis database and copy its TLS `rediss://...` URI.

## Run the PostgreSQL Migration

Run this from Windows PowerShell after creating Neon:

```powershell
$env:DATABASE_URL = 'postgresql://...'
$env:DATABASE_SSL = 'true'
Set-Location services/auth-service
npm.cmd run db:migrate
```

The migration is idempotent and now uses the supplied `DATABASE_URL`; it no longer replaces it with localhost.

## Deploy on Render

1. In Render, choose **New > Blueprint**, connect this repository, and use `render.yaml`.
2. Deploy `devsphere-auth`. Set `DATABASE_URL`, `DATABASE_SSL=true`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and a strong `AUDIT_SERVICE_TOKEN`. Copy its public URL.
3. Deploy `devsphere-api-gateway`. Set `DATABASE_URL`, `DATABASE_SSL=true`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `AUTH_SERVICE_URL` to the Auth URL, `AUDIT_SERVICE_TOKEN` to the same secret used by Auth, and a strong `INTERNAL_SERVICE_TOKEN`. Leave `KAFKA_BROKERS` unset unless you have also configured a broker and notification worker. Copy its public URL.
4. Deploy `devsphere-chat`. Set `MONGODB_URI`, `JWT_ACCESS_SECRET`, `REDIS_URL`, `API_GATEWAY_URL` to the Gateway URL, and `INTERNAL_SERVICE_TOKEN` to the same secret used by Gateway. Copy its public URL.
5. Deploy `devsphere-frontend`. Set `AUTH_SERVICE_URL`, `API_GATEWAY_URL`, and `CHAT_SERVICE_URL` to the three public Render URLs, without trailing slashes. Copy the frontend URL.
6. Set Auth, Gateway, and Chat `FRONTEND_URL` to the exact frontend `https://...onrender.com` URL. Set Gateway `APP_URL` to that same URL. Redeploy those services.

Render supplies `PORT`; do not replace it with a fixed port. The services bind to `0.0.0.0`.

## Environment Variables

Never put secrets in `VITE_*` variables.

| Service | Variables |
| --- | --- |
| Auth | `PORT`, `NODE_ENV`, `DATABASE_URL`, `DATABASE_SSL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `AUDIT_SERVICE_TOKEN`, `FRONTEND_URL`, `COOKIE_SAME_SITE` |
| Gateway | `PORT`, `NODE_ENV`, `DATABASE_URL`, `DATABASE_SSL`, `REDIS_URL`, `JWT_ACCESS_SECRET`, `AUDIT_SERVICE_TOKEN`, `INTERNAL_SERVICE_TOKEN`, `FRONTEND_URL`, `APP_URL`, `AUTH_SERVICE_URL` |
| Chat | `PORT`, `NODE_ENV`, `MONGODB_URI`, `JWT_ACCESS_SECRET`, `REDIS_URL`, `API_GATEWAY_URL`, `INTERNAL_SERVICE_TOKEN`, `FRONTEND_URL` |
| Frontend proxy | `PORT`, `AUTH_SERVICE_URL`, `API_GATEWAY_URL`, `CHAT_SERVICE_URL` |
| Optional direct frontend mode | `VITE_AUTH_BASE_URL`, `VITE_API_BASE_URL`, `VITE_CHAT_BASE_URL`, `VITE_SOCKET_BASE_URL` |

For this proxy architecture, leave Vite URL variables unset and use `COOKIE_SAME_SITE=strict`. Set `COOKIE_SAME_SITE=none` only for an intentionally cross-site frontend, where browser third-party-cookie rules can disrupt refresh.
Set the same strong `AUDIT_SERVICE_TOKEN` on Auth and Gateway; audit ingestion rejects requests unless this internal-service credential is configured and valid.
For optional File Service deployment, set `DATABASE_URL`, `DATABASE_SSL`, `JWT_ACCESS_SECRET`, `API_GATEWAY_URL`, and the same `INTERNAL_SERVICE_TOKEN` used by Gateway. Configure `S3_BUCKET`, `S3_REGION`, and, for S3-compatible providers, `S3_ENDPOINT`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, and `S3_FORCE_PATH_STYLE`.
For optional notifications, set `KAFKA_BROKERS` and `NOTIFICATION_TOPIC` on Gateway and the notification worker, then configure the worker's `DATABASE_URL`, `DATABASE_SSL`, `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`, and `NOTIFICATION_DLQ_TOPIC`. The Gateway initializes its PostgreSQL outbox and dispatches committed invite events with retry/backoff; expired invite events are scrubbed, and published/expired rows are purged after 30 days. The existing worker persists delivery status, deduplicates Kafka events by event ID, recovers stale claims, retries failures, and publishes exhausted or invalid events to the dead-letter topic. SMTP delivery is at-least-once if the provider accepts a message but the worker cannot persist the success; the stable message ID helps identify duplicates but cannot guarantee provider-side deduplication.

## CORS, Cookies, and Socket.IO

Backends accept only the exact `FRONTEND_URL` with credentials, never `*`. The refresh cookie is httpOnly, Secure in production, hashed in PostgreSQL, and rotated at `/auth/refresh`.

Socket.IO uses `wss://<frontend>/socket.io`. nginx forwards the upgrade headers to Chat. Connections are disconnected when their access token expires; the client defaults to its current origin and retains reconnection for cold starts, deploys, and platform maintenance.

For multiple Chat instances, configure all instances with the same Redis URL and use a load balancer with sticky sessions while polling transport is enabled. Redis distributes Socket.IO events and presence, but does not replace session affinity for polling. The free Render blueprint intentionally runs a single Chat instance.

## Verify the Live Application

1. Visit `https://<frontend>/health`; expect `ok`.
2. Register, log in, create a workspace and channel, then refresh the page to confirm token refresh.
3. In a private browser window, create an invited user, accept the invite, and verify members.
4. Open the same channel in both windows. Verify message history, real-time messages, typing, reactions, and presence.
5. Check `/health` and Render logs for Auth, Gateway, and Chat. Chat logs should record the Socket.IO connection.

## Redeploy and Troubleshoot

Push to the connected branch for automatic deploys, or select **Manual Deploy > Deploy latest commit** in Render. Redeploy the frontend after changing upstream URLs.

- A first request taking roughly a minute is a Free Render cold start.
- A CORS error means `FRONTEND_URL` does not exactly match the frontend HTTPS URL.
- MongoDB failures usually mean Atlas Network Access or `MONGODB_URI` is wrong.
- Redis failures usually mean `REDIS_URL` is not the Upstash `rediss://` URI.
- If Socket.IO fails, verify the three frontend upstream URLs have no trailing slash.
- SMTP delivery is optional. Render Free blocks common SMTP ports, so the core demo uses the returned invite link rather than requiring email.
- Upload health checks require the configured PostgreSQL database, S3-compatible bucket, and Gateway internal authorization endpoint to be reachable.

## Security Checklist

- Keep independent, long random JWT access and refresh secrets.
- Keep database URLs and secrets out of Git, screenshots, README files, and Vite variables.
- Use `NODE_ENV=production`, HTTPS URLs, exact CORS origins, and `COOKIE_SAME_SITE=strict`.
- Do not enable optional uploads or Kafka delivery until their external storage, broker, and SMTP settings are configured.
