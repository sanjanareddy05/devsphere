const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const OBJECT_ID_PATTERN = /^[0-9a-f]{24}$/i;
const EMOJI_PATTERN = /^(?=.*\p{Extended_Pictographic})[\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\uFE0F\u200D]+$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isChannelPayload(
  value: unknown
): value is Record<string, unknown> & { channelId: string } {
  return isRecord(value) && typeof value.channelId === 'string' && UUID_PATTERN.test(value.channelId);
}

export function isSendMessagePayload(
  value: unknown
): value is { channelId: string; workspaceId: string; content: string; clientMessageId: string } {
  return isChannelPayload(value)
    && typeof value.workspaceId === 'string'
    && UUID_PATTERN.test(value.workspaceId)
    && typeof value.clientMessageId === 'string'
    && UUID_PATTERN.test(value.clientMessageId)
    && typeof value.content === 'string'
    && value.content.trim().length > 0
    && value.content.length <= 4000;
}

export function isReactionPayload(
  value: unknown
): value is { messageId: string; channelId: string; emoji: string } {
  return isChannelPayload(value)
    && typeof value.messageId === 'string'
    && OBJECT_ID_PATTERN.test(value.messageId)
    && typeof value.emoji === 'string'
    && value.emoji.length <= 32
    && EMOJI_PATTERN.test(value.emoji);
}
