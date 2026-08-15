# Production Deployment

This project can be deployed on any Linux server that has Docker and Docker Compose.
Everything in this guide uses free/open-source software. You only need a machine to run it on.

## 1. Prepare the server

Install:

- Docker Engine
- Docker Compose plugin
- Git

Free hosting options:

- Your own laptop or desktop for local/LAN use
- An old PC or mini PC on your network
- Oracle Cloud Always Free VM, if available in your region
- Any free student/community Linux VM you already have access to

No paid managed database is required. Postgres, MongoDB, Redis, Kafka, Prometheus, and Grafana all run in Docker.

Clone the repository on the server:

```bash
git clone <your-repo-url> devsphere
cd devsphere
```

## 2. Configure production environment

Create the production env file:

```bash
cp .env.production.example .env.production
```

Edit `.env.production` and replace every placeholder. Generate strong secrets:

```bash
openssl rand -hex 32
```

Set `APP_URL` and `FRONTEND_URL` to the public URL users will visit, for example:

```bash
APP_URL=https://devsphere.example.com
FRONTEND_URL=https://devsphere.example.com
```

## 3. Deploy

From the repository root:

```bash
docker compose --env-file .env.production -f infra/docker-compose.prod.yml up -d --build
```

The production compose file:

- builds all services
- starts Postgres, MongoDB, and Redis on the private Docker network
- runs the Postgres migration automatically
- exposes only the frontend web port
- restarts app services if the server reboots

Optional Phase 2 services:

```bash
docker compose --env-file .env.production -f infra/docker-compose.prod.yml --profile phase2 up -d --build
```

Optional observability stack:

```bash
docker compose --env-file .env.production -f infra/docker-compose.prod.yml --profile observability up -d
```

Prometheus will be available on port `9090`.
Grafana will be available on port `3005`.
The app services expose free Prometheus-compatible metrics at `/metrics`.

## 4. Verify

```bash
docker compose --env-file .env.production -f infra/docker-compose.prod.yml ps
curl http://localhost/health
curl http://localhost:3000/health
curl http://localhost:3001/health
curl http://localhost:3002/health
```

The frontend container exposes `/health` at the public web port, while the service containers expose their own health endpoints on their internal ports. Open your configured domain in the browser after the health checks pass.

## 5. Update an existing deployment

```bash
git pull
docker compose --env-file .env.production -f infra/docker-compose.prod.yml up -d --build
```

## 6. Stop

```bash
docker compose --env-file .env.production -f infra/docker-compose.prod.yml down
```

Do not use `-v` unless you intentionally want to delete Postgres and MongoDB data.
