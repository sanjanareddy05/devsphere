import { z } from 'zod';

export const eventSchema = z.object({
  eventId: z.string().uuid(),
  type: z.literal('email'),
  recipient: z.string().email(),
  subject: z.string().min(1).max(200),
  text: z.string().min(1).max(10000),
  html: z.string().max(20000).optional(),
  workspaceId: z.string().uuid().optional(),
}).strict();

export type EmailEvent = z.infer<typeof eventSchema>;
