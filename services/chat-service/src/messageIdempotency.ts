import { Message } from './db';

export async function insertMessageIdempotently(
  insert: () => Promise<Message>,
  findExisting: () => Promise<Message | null>,
  message: Message
): Promise<Message> {
  try {
    return await insert();
  } catch (error) {
    if (!isDuplicateKeyError(error)) throw error;

    const existing = await findExisting();
    if (
      existing
      && existing.channelId === message.channelId
      && existing.workspaceId === message.workspaceId
      && existing.senderId === message.senderId
      && existing.clientMessageId === message.clientMessageId
      && existing.content === message.content
    ) {
      return existing;
    }

    throw new Error('Message idempotency key conflict');
  }
}

function isDuplicateKeyError(error: unknown): boolean {
  return typeof error === 'object'
    && error !== null
    && 'code' in error
    && error.code === 11000;
}
