import fs from 'fs';
import path from 'path';
import { Pool } from 'pg';
import { EmailNotification, publishEmailNotification } from './notifications';

interface OutboxEvent {
  id: string;
  event_type: string;
  payload: EmailNotification;
  attempts: number;
  claim_token: string;
}

const claimBatchSize = 20;
const processingLeaseMs = 5 * 60 * 1000;
const maxRetryDelayMs = 60 * 60 * 1000;
const cleanupIntervalMs = 60 * 60 * 1000;

export async function initializeOutbox(pool: Pool): Promise<void> {
  const schema = fs.readFileSync(path.resolve(__dirname, '..', 'db', 'schema.sql'), 'utf8');
  await pool.query(schema);
}

export function startOutboxDispatcher(pool: Pool): () => void {
  let dispatching = false;
  let lastCleanupAt = 0;
  const dispatch = async () => {
    if (dispatching) return;
    dispatching = true;
    try {
      if (Date.now() - lastCleanupAt >= cleanupIntervalMs) {
        lastCleanupAt = Date.now();
        await pool.query(
          `UPDATE api_gateway.outbox_events
           SET status = 'failed', payload = '{}'::jsonb, processing_at = NULL,
               last_error = COALESCE(last_error, 'Event expired before publication')
           WHERE status IN ('pending', 'processing', 'failed')
             AND expires_at <= now() AND payload <> '{}'::jsonb`
        );
        await pool.query(
          `DELETE FROM api_gateway.outbox_events
           WHERE (status = 'published' AND published_at < now() - interval '30 days')
              OR (status = 'failed' AND expires_at <= now()
                  AND created_at < now() - interval '30 days')`
        );
      }
      await dispatchBatch(pool);
    } catch (error) {
      console.error('[outbox] dispatch batch failed:', error);
    } finally {
      dispatching = false;
    }
  };

  const timer = setInterval(() => { void dispatch(); }, 1000);
  timer.unref();
  void dispatch();
  return () => clearInterval(timer);
}

async function dispatchBatch(pool: Pool): Promise<void> {
  const { rows } = await pool.query<OutboxEvent>(
    `WITH candidates AS (
       SELECT id
       FROM api_gateway.outbox_events
       WHERE (
         status IN ('pending', 'failed') AND next_retry_at <= now()
         AND (expires_at IS NULL OR expires_at > now())
       ) OR (
         status = 'processing'
         AND (expires_at IS NULL OR expires_at > now())
         AND processing_at < now() - ($2::bigint * interval '1 millisecond')
       )
       ORDER BY created_at ASC
       LIMIT $1
       FOR UPDATE SKIP LOCKED
     )
     UPDATE api_gateway.outbox_events AS events
     SET status = 'processing',
         attempts = events.attempts + 1,
         processing_at = now(),
           claim_token = md5(random()::text || clock_timestamp()::text || events.id::text),
         last_error = NULL
     FROM candidates
     WHERE events.id = candidates.id
       RETURNING events.id, events.event_type, events.payload, events.attempts, events.claim_token`,
    [claimBatchSize, processingLeaseMs]
  );

  await Promise.all(rows.map((event) => publishOutboxEvent(pool, event)));
}

async function publishOutboxEvent(pool: Pool, event: OutboxEvent): Promise<void> {
  try {
    if (event.event_type !== 'email') {
      throw new Error(`Unsupported outbox event type: ${event.event_type}`);
    }
    await publishEmailNotification(event.payload);
    await pool.query(
      `UPDATE api_gateway.outbox_events
       SET status = 'published', published_at = now(), processing_at = NULL,
           claim_token = NULL, payload = '{}'::jsonb, last_error = NULL
       WHERE id = $1 AND status = 'processing' AND claim_token = $2`,
      [event.id, event.claim_token]
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown outbox publication error';
    const retryDelayMs = Math.min(
      maxRetryDelayMs,
      1000 * (2 ** Math.min(event.attempts, 12))
    );
    await pool.query(
      `UPDATE api_gateway.outbox_events
       SET status = 'failed', next_retry_at = now() + ($2::bigint * interval '1 millisecond'),
           processing_at = NULL, claim_token = NULL, last_error = $3
       WHERE id = $1 AND status = 'processing' AND claim_token = $4`,
      [event.id, retryDelayMs, message.slice(0, 2000), event.claim_token]
    );
    console.error('[outbox] publication failed; retry scheduled', {
      eventId: event.id,
      eventType: event.event_type,
      attempts: event.attempts,
      error: message,
    });
  }
}
