import { z } from 'zod';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const ALLOWED_CONTENT_TYPES = [
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/avif',
  'application/pdf',
  'text/plain',
] as const;

const allowedExtensions: Record<typeof ALLOWED_CONTENT_TYPES[number], string[]> = {
  'image/png': ['png'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/gif': ['gif'],
  'image/webp': ['webp'],
  'image/bmp': ['bmp'],
  'image/avif': ['avif'],
  'application/pdf': ['pdf'],
  'text/plain': ['txt'],
};

export const presignSchema = z.object({
  workspaceId: z.string().uuid(),
  channelId: z.string().uuid(),
  filename: z.string().trim().min(1).max(255)
    .refine((value) => !/[\\/\u0000-\u001f\u007f]/.test(value), 'Invalid filename'),
  contentType: z.enum(ALLOWED_CONTENT_TYPES),
  sizeBytes: z.number().int().min(1).max(MAX_FILE_BYTES),
}).strict().superRefine(({ filename, contentType }, context) => {
  const extension = filename.toLowerCase().split('.').pop();
  if (!extension || !allowedExtensions[contentType].includes(extension)) {
    context.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['filename'],
      message: 'Filename extension must match the declared content type',
    });
  }
});
