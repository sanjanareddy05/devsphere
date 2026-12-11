import crypto from 'crypto';

export type AuditEvent = {
  action: string;
  userId?: string;
  workspaceId?: string;
  target?: string;
  metadata?: Record<string, unknown>;
};

export async function logAuditEvent(event: AuditEvent) {
  const payload = {
    timestamp: new Date().toISOString(),
    eventId: crypto.randomUUID(),
    service: 'api-gateway',
    ...event,
  };

  // Try to forward to auth-service audit endpoint if configured
  const authUrl = process.env.AUTH_SERVICE_URL || process.env.AUTH_URL || 'http://localhost:3001';
  try {
    const serviceToken = process.env.AUDIT_SERVICE_TOKEN;
    if (typeof fetch !== 'undefined' && serviceToken) {
      const { userId, ...auditData } = event;
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        'x-audit-service-token': serviceToken,
      };
      if (userId) headers['x-audit-actor-id'] = userId;
      const response = await fetch(`${authUrl}/audit`, {
        method: 'POST',
        headers,
        body: JSON.stringify(auditData),
      });
      if (!response.ok) throw new Error(`Audit service returned ${response.status}`);
    } else {
      console.warn('[audit] forwarding skipped: AUDIT_SERVICE_TOKEN is not configured');
    }
  } catch (err) {
    // best-effort
    console.warn('[audit] forward failed', err);
  }

  console.log(JSON.stringify(payload));
}
