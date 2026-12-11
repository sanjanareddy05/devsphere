import { Kafka, Producer } from 'kafkajs';

export interface EmailNotification {
  eventId: string;
  type: 'email';
  recipient: string;
  subject: string;
  text: string;
  html: string;
  workspaceId?: string;
}

export function escapeHtml(value: string): string {
  const entities: Record<string, string> = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  };
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

const brokers = (process.env.KAFKA_BROKERS || '').split(',').map((broker) => broker.trim()).filter(Boolean);
const topic = process.env.NOTIFICATION_TOPIC || 'devsphere.notifications';
let producer: Producer | null = null;
let connecting: Promise<void> | null = null;
let producerConnected = false;

export async function publishEmailNotification(
  event: EmailNotification
): Promise<void> {
  if (brokers.length === 0) throw new Error('KAFKA_BROKERS is not configured');
  if (!producer) {
    producer = new Kafka({ clientId: 'devsphere-api-gateway', brokers }).producer();
  }

  if (!connecting && !producerConnected) {
    connecting = producer.connect()
      .then(() => { producerConnected = true; })
      .finally(() => { connecting = null; });
  }
  if (connecting) await connecting;

  await producer.send({
    topic,
    acks: -1,
    messages: [{ key: event.eventId, value: JSON.stringify(event) }],
  });
}
