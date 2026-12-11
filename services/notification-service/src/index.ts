import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { createTransport } from 'nodemailer';
import { Kafka, EachMessagePayload, Producer } from 'kafkajs';
import { Pool } from 'pg';
import { eventSchema, EmailEvent } from './eventSchema';

const brokers = (process.env.KAFKA_BROKERS || 'localhost:9092')
  .split(',')
  .map((broker) => broker.trim())
  .filter(Boolean);
const topic = process.env.NOTIFICATION_TOPIC || 'devsphere.notifications';
const deadLetterTopic = process.env.NOTIFICATION_DLQ_TOPIC || `${topic}.dead-letter`;
const maxAttempts = 4;
const retryDelaysMs = [500, 1500, 3500];
const processingLeaseMs = 15 * 60 * 1000;
const recoveryIntervalMs = 30_000;
const recoveryBatchSize = 50;
const database = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true',
  max: 5,
  connectionTimeoutMillis: 2000,
});
const kafka = new Kafka({ clientId: 'devsphere-notification-service', brokers });
const consumer = kafka.consumer({ groupId: 'notification-service' });
const producer = kafka.producer();
const emailTransport = createTransport({
  host: process.env.SMTP_HOST || 'localhost',
  port: Number(process.env.SMTP_PORT || 25),
  secure: process.env.SMTP_SECURE === 'true',
  auth: process.env.SMTP_USER && process.env.SMTP_PASS
    ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS }
    : undefined,
  connectionTimeout: 10_000,
  greetingTimeout: 10_000,
  socketTimeout: 60_000,
});
const emailFrom = process.env.SMTP_FROM || 'devsphere@localhost';

interface NotificationSource {
  topic: string;
  partition: number;
  message: { offset: string };
}

interface StaleNotification {
  event_id: string;
  recipient: string;
  subject: string;
  text_body: string;
  html_body: string | null;
  source_topic: string | null;
  source_partition: number | null;
  source_offset: string | null;
}

let recoveryTimer: NodeJS.Timeout | null = null;

async function initializeDatabase(): Promise<void> {
  const schema = fs.readFileSync(path.resolve(process.cwd(), 'db', 'schema.sql'), 'utf8');
  await database.query(schema);
}

async function publishDeadLetter(
  source: NotificationSource,
  sourceId: string,
  payload: unknown,
  error: string
): Promise<void> {
  await database.query(
    `INSERT INTO notification_service.dead_letters
       (source_id, topic, partition_id, message_offset, payload, error)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (source_id) DO UPDATE SET error = EXCLUDED.error`,
    [
      sourceId,
      source.topic,
      source.partition,
      source.message.offset,
      JSON.stringify(payload),
      error.slice(0, 2000),
    ]
  );
  const { rows: [deadLetter] } = await database.query(
    'SELECT published_at FROM notification_service.dead_letters WHERE source_id = $1',
    [sourceId]
  );
  if (deadLetter.published_at) return;

  await producer.send({
    topic: deadLetterTopic,
    acks: -1,
    messages: [{
      key: sourceId,
      value: JSON.stringify({
        sourceId,
        sourceTopic: source.topic,
        partition: source.partition,
        offset: source.message.offset,
        payload,
        error: error.slice(0, 2000),
        failedAt: new Date().toISOString(),
      }),
    }],
  });
  await database.query(
    'UPDATE notification_service.dead_letters SET published_at = now() WHERE source_id = $1',
    [sourceId]
  );
}

async function deadLetterEvent(
  source: NotificationSource,
  event: EmailEvent,
  error: string
): Promise<void> {
  await database.query(
    `UPDATE notification_service.notifications
     SET status = 'dead_letter', updated_at = now(), last_error = $2
     WHERE event_id = $1`,
    [event.eventId, error.slice(0, 2000)]
  );
  await publishDeadLetter(source, event.eventId, event, error);
}

async function sendEmail(source: NotificationSource, event: EmailEvent): Promise<void> {
  await database.query(
    `INSERT INTO notification_service.notifications
       (event_id, recipient, subject, text_body, html_body,
        source_topic, source_partition, source_offset)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (event_id) DO NOTHING
     RETURNING event_id`,
    [
      event.eventId,
      event.recipient,
      event.subject,
      event.text,
      event.html ?? null,
      source.topic,
      source.partition,
      source.message.offset,
    ]
  );

  let { rows: [claimed] } = await database.query(
    `UPDATE notification_service.notifications
     SET status = 'processing', attempts = attempts + 1,
         processing_at = now(), updated_at = now()
     WHERE event_id = $1
       AND (
         status = 'pending'
         OR (status = 'processing'
             AND processing_at < now() - ($2::bigint * interval '1 millisecond'))
       )
     RETURNING attempts`,
    [event.eventId, processingLeaseMs]
  );
  if (!claimed) {
    const { rows: [stored] } = await database.query(
      `SELECT status, last_error FROM notification_service.notifications WHERE event_id = $1`,
      [event.eventId]
    );
    if (stored.status === 'delivered') return;
    if (stored.status === 'dead_letter') {
      await publishDeadLetter(source, event.eventId, event, stored.last_error || 'Delivery failed');
    }
    return;
  }

  let attempts = Number(claimed.attempts);
  while (attempts <= maxAttempts) {
    let smtpFailed = false;
    let smtpError: unknown;
    try {
      await emailTransport.sendMail({
        from: emailFrom,
        to: event.recipient,
        subject: event.subject,
        text: event.text,
        html: event.html,
        messageId: `<${event.eventId}@devsphere.local>`,
      });
    } catch (error) {
      smtpFailed = true;
      smtpError = error;
    }

    if (!smtpFailed) {
      await database.query(
        `UPDATE notification_service.notifications
         SET status = 'delivered', attempts = $2, last_error = NULL,
             processing_at = NULL, delivered_at = now(), updated_at = now()
         WHERE event_id = $1`,
        [event.eventId, attempts]
      );
      return;
    }

    const message = smtpError instanceof Error ? smtpError.message : 'Unknown SMTP error';
    await database.query(
      `UPDATE notification_service.notifications
       SET status = $4, processing_at = NULL, last_error = $3, updated_at = now()
       WHERE event_id = $1`,
      [event.eventId, attempts, message.slice(0, 2000), attempts >= maxAttempts ? 'dead_letter' : 'pending']
    );
    if (attempts >= maxAttempts) {
      await deadLetterEvent(source, event, message);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempts - 1] || 3500));
    const { rows: [retry] } = await database.query(
      `UPDATE notification_service.notifications
       SET status = 'processing', attempts = attempts + 1,
           processing_at = now(), updated_at = now()
       WHERE event_id = $1 AND status = 'pending'
       RETURNING attempts`,
      [event.eventId]
    );
    if (!retry) return;
    attempts = Number(retry.attempts);
  }
}

async function recoverStaleNotifications(): Promise<void> {
  const { rows } = await database.query<StaleNotification>(
    `SELECT event_id, recipient, subject, text_body, html_body,
            source_topic, source_partition, source_offset
     FROM notification_service.notifications
     WHERE status = 'processing'
       AND processing_at < now() - ($1::bigint * interval '1 millisecond')
     ORDER BY processing_at ASC
     LIMIT $2`,
    [processingLeaseMs, recoveryBatchSize]
  );

  for (const notification of rows) {
    const event: EmailEvent = {
      eventId: notification.event_id,
      type: 'email',
      recipient: notification.recipient,
      subject: notification.subject,
      text: notification.text_body,
      html: notification.html_body ?? undefined,
    };
    const source: NotificationSource = {
      topic: notification.source_topic || topic,
      partition: notification.source_partition ?? 0,
      message: { offset: notification.source_offset || notification.event_id },
    };
    try {
      await sendEmail(source, event);
    } catch (error) {
      console.error('[notification-service] stale notification recovery failed', {
        eventId: event.eventId,
        error: error instanceof Error ? error.message : 'Unknown recovery error',
      });
    }
  }
}

async function handleMessage(source: EachMessagePayload): Promise<void> {
  const raw = source.message.value?.toString();
  const sourceId = `${source.topic}:${source.partition}:${source.message.offset}`;
  if (!raw) {
    await publishDeadLetter(source, sourceId, { raw: null }, 'Message value is empty');
    return;
  }

  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    await publishDeadLetter(source, sourceId, { raw }, 'Message is not valid JSON');
    return;
  }

  const parsed = eventSchema.safeParse(value);
  if (!parsed.success) {
    await publishDeadLetter(source, sourceId, value, parsed.error.message);
    return;
  }
  await sendEmail(source, parsed.data);
}

let producerConnected = false;
let consumerConnected = false;

async function start(): Promise<void> {
  await initializeDatabase();
  if (!producerConnected) {
    await producer.connect();
    producerConnected = true;
  }
  if (!consumerConnected) {
    await consumer.connect();
    consumerConnected = true;
  }
  await consumer.subscribe({ topic, fromBeginning: false });
  await recoverStaleNotifications();
  if (!recoveryTimer) {
    recoveryTimer = setInterval(() => {
      void recoverStaleNotifications().catch((error) => {
        console.error('[notification-service] stale notification scan failed:', error);
      });
    }, recoveryIntervalMs);
    recoveryTimer.unref();
  }
  await consumer.run({
    eachMessage: async (message) => {
      try {
        await handleMessage(message);
      } catch (err) {
        console.error('[notification-service] processing failed; Kafka will retry', {
          topic: message.topic,
          partition: message.partition,
          offset: message.message.offset,
          error: err instanceof Error ? err.message : 'Unknown error',
        });
        throw err;
      }
    },
  });
  console.log(`[notification-service] consuming ${topic} from ${brokers.join(',')}`);
}

function retryStart(attempt = 1, error?: unknown): void {
  console.error(`[notification-service] startup failed; retrying in 5s (attempt ${attempt})`, error);
  setTimeout(() => {
    void start().catch((startError) => retryStart(attempt + 1, startError));
  }, 5000);
}

void start().catch((error) => retryStart(1, error));

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (recoveryTimer) clearInterval(recoveryTimer);
    void Promise.allSettled([
      consumer.stop(),
      consumer.disconnect(),
      producer.disconnect(),
      database.end(),
    ]).then((results) => {
      for (const result of results) {
        if (result.status === 'rejected') {
          console.error('[notification-service] shutdown operation failed:', result.reason);
        }
      }
      process.exitCode = results.some((result) => result.status === 'rejected') ? 1 : 0;
    });
  });
}
