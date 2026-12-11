import { Request, Response, NextFunction } from 'express';

const startedAt = Date.now();
const requests = new Map<string, number>();

export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  res.on('finish', () => {
    const route = req.route?.path || 'unmatched';
    const key = `${req.method}|${route}|${res.statusCode}`;
    requests.set(key, (requests.get(key) || 0) + 1);
  });
  next();
}

export function metricsHandler(_req: Request, res: Response) {
  const lines = [
    '# HELP devsphere_uptime_seconds Service uptime in seconds',
    '# TYPE devsphere_uptime_seconds gauge',
    `devsphere_uptime_seconds{service="chat-service"} ${Math.floor((Date.now() - startedAt) / 1000)}`,
    '# HELP devsphere_http_requests_total Total HTTP requests',
    '# TYPE devsphere_http_requests_total counter',
  ];

  for (const [key, value] of requests.entries()) {
    const [method, route, status] = key.split('|');
    lines.push(`devsphere_http_requests_total{service="chat-service",method="${method}",route="${route}",status="${status}"} ${value}`);
  }

  res.type('text/plain').send(`${lines.join('\n')}\n`);
}
