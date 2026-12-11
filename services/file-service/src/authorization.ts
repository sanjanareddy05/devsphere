interface ChannelAuthorization {
  channelBelongsToWorkspace: boolean;
  canAccessChannel: boolean;
}

function isChannelAuthorization(value: unknown): value is ChannelAuthorization {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  return typeof result.channelBelongsToWorkspace === 'boolean'
    && typeof result.canAccessChannel === 'boolean';
}

export async function canAccessChannel(
  userId: string,
  channelId: string,
  workspaceId: string
): Promise<boolean> {
  const token = process.env.INTERNAL_SERVICE_TOKEN;
  if (!token) throw new Error('INTERNAL_SERVICE_TOKEN is required for file authorization');

  const apiUrl = (process.env.API_GATEWAY_URL || 'http://localhost:3000').replace(/\/$/, '');
  const response = await fetch(`${apiUrl}/internal/channel-access`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-internal-service-token': token,
    },
    body: JSON.stringify({ userId, channelId, workspaceId }),
    signal: AbortSignal.timeout(3000),
  });
  if (!response.ok) throw new Error(`Workspace authorization service returned ${response.status}`);

  const result: unknown = await response.json();
  if (!isChannelAuthorization(result)) {
    throw new Error('Workspace authorization service returned an invalid response');
  }
  return result.channelBelongsToWorkspace && result.canAccessChannel;
}

export async function pingWorkspaceApi(): Promise<void> {
  const apiUrl = (process.env.API_GATEWAY_URL || 'http://localhost:3000').replace(/\/$/, '');
  const response = await fetch(`${apiUrl}/health`, { signal: AbortSignal.timeout(3000) });
  if (!response.ok) throw new Error(`Workspace API health check returned ${response.status}`);
}
