import 'dotenv/config';
import { Kafka } from 'kafkajs';

const brokers = (process.env.KAFKA_BROKERS || 'localhost:9092').split(',');
const topic = process.env.NOTIFICATION_TOPIC || 'devsphere.notifications';

async function start() {
  const kafka = new Kafka({ clientId: 'devsphere-notification-service', brokers });
  const consumer = kafka.consumer({ groupId: 'notification-service' });

  const connectWithRetry = async (attempt = 1) => {
    try {
      await consumer.connect();
      await consumer.subscribe({ topic, fromBeginning: false });

      await consumer.run({
        eachMessage: async ({ message }) => {
          const value = message.value?.toString();
          if (!value) return;

          // Phase 2 delivery providers plug in here: email, in-app, push.
          console.log('[notification-service] received notification event', value);
        },
      });

      console.log(`[notification-service] consuming ${topic} from ${brokers.join(',')}`);
    } catch (error) {
      console.warn(`[notification-service] Kafka unavailable, retrying in 5s (attempt ${attempt})`, error);
      setTimeout(() => {
        void connectWithRetry(attempt + 1);
      }, 5000);
    }
  };

  await connectWithRetry();
}

start().catch((error) => {
  console.error('[notification-service] failed to start:', error);
  process.exit(1);
});
