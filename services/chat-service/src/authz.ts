import { optionalEnv } from './config';

const API_GATEWAY_URL = optionalEnv('API_GATEWAY_URL', 'http://localhost:3000').replace(/\/$/, '');
const INTERNAL_SERVICE_TOKEN = process.env.INTERNAL_SERVICE_TOKEN || '';

interface ChannelAuthorization {
  channelBelongsToWorkspace: boolean;
  canAccessChannel: boolean;
}

async function requestAuthorization(
  channelId: string,
  userId?: string,
  workspaceId?: string
): Promise<ChannelAuthorization> {
  if (!INTERNAL_SERVICE_TOKEN) {
    throw new Error('INTERNAL_SERVICE_TOKEN is required for chat authorization');
  }

  const response = await fetch(`${API_GATEWAY_URL}/internal/channel-access`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-service-token': INTERNAL_SERVICE_TOKEN,
    },
    body: JSON.stringify({ channelId, userId, workspaceId }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) {
    throw new Error(`Workspace authorization service returned ${response.status}`);
  }

  const result: unknown = await response.json();
  if (
    typeof result !== 'object'
    || result === null
    || typeof (result as ChannelAuthorization).channelBelongsToWorkspace !== 'boolean'
    || typeof (result as ChannelAuthorization).canAccessChannel !== 'boolean'
  ) {
    throw new Error('Workspace authorization service returned an invalid response');
  }
  return result as ChannelAuthorization;
}

export async function canAccessChannel(userId: string, channelId: string): Promise<boolean> {
  const result = await requestAuthorization(channelId, userId);
  return result.canAccessChannel;
}

export async function getAuthorizedChannelUserIds(
  channelId: string,
  userIds: string[]
): Promise<Set<string>> {
  if (!INTERNAL_SERVICE_TOKEN) {
    throw new Error('INTERNAL_SERVICE_TOKEN is required for chat authorization');
  }
  if (userIds.length === 0) return new Set();

  const response = await fetch(`${API_GATEWAY_URL}/internal/channel-authorized-users`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-service-token': INTERNAL_SERVICE_TOKEN,
    },
    body: JSON.stringify({ channelId, userIds }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) {
    throw new Error(`Workspace authorization service returned ${response.status}`);
  }

  const result: unknown = await response.json();
  if (
    typeof result !== 'object'
    || result === null
    || !Array.isArray((result as { userIds?: unknown }).userIds)
    || !(result as { userIds: unknown[] }).userIds.every((id) => typeof id === 'string')
  ) {
    throw new Error('Workspace authorization service returned an invalid channel user list');
  }
  return new Set((result as { userIds: string[] }).userIds);
}

export async function channelBelongsToWorkspace(channelId: string, workspaceId: string): Promise<boolean> {
  const result = await requestAuthorization(channelId, undefined, workspaceId);
  return result.channelBelongsToWorkspace;
}

export async function getUserWorkspaceIds(userId: string): Promise<string[]> {
  if (!INTERNAL_SERVICE_TOKEN) {
    throw new Error('INTERNAL_SERVICE_TOKEN is required for chat authorization');
  }

  const response = await fetch(`${API_GATEWAY_URL}/internal/user-workspaces`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-service-token': INTERNAL_SERVICE_TOKEN,
    },
    body: JSON.stringify({ userId }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) {
    throw new Error(`Workspace authorization service returned ${response.status}`);
  }
  const result: unknown = await response.json();
  if (
    typeof result !== 'object'
    || result === null
    || !Array.isArray((result as { workspaceIds?: unknown }).workspaceIds)
    || !(result as { workspaceIds: unknown[] }).workspaceIds.every((id) => typeof id === 'string')
  ) {
    throw new Error('Workspace authorization service returned an invalid workspace list');
  }
  return (result as { workspaceIds: string[] }).workspaceIds;
}

export async function pingWorkspaceGateway(): Promise<void> {
  const response = await fetch(`${API_GATEWAY_URL}/health`, { signal: AbortSignal.timeout(3000) });
  if (!response.ok) {
    throw new Error(`Workspace API health check returned ${response.status}`);
  }
}
