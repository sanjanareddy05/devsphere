import {
  CreateBucketCommand,
  HeadBucketCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import { MAX_FILE_BYTES } from './fileSchemas';

const bucket = process.env.S3_BUCKET || '';
if (!bucket) throw new Error('Missing required environment variable: S3_BUCKET');

export const FILE_UPLOAD_TTL_SECONDS = 10 * 60;

export const s3 = new S3Client({
  region: process.env.S3_REGION || 'us-east-1',
  endpoint: process.env.S3_ENDPOINT || undefined,
  forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
  credentials: process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY
    ? {
        accessKeyId: process.env.S3_ACCESS_KEY_ID,
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY,
      }
    : undefined,
});

export async function initializeBucket(): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  }
}

export async function createUploadForm(
  key: string,
  contentType: string
): Promise<{ url: string; fields: Record<string, string> }> {
  return createPresignedPost(s3, {
    Bucket: bucket,
    Key: key,
    Expires: FILE_UPLOAD_TTL_SECONDS,
    Fields: { 'Content-Type': contentType },
    Conditions: [
      ['content-length-range', 1, MAX_FILE_BYTES],
      ['eq', '$Content-Type', contentType],
    ],
  });
}

export async function createDownloadUrl(key: string, filename: string): Promise<string> {
  return getSignedUrl(
    s3,
    new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentType: 'application/octet-stream',
      ResponseContentDisposition: `attachment; filename="${filename.replace(/["\\\r\n]/g, '_')}"`,
    }),
    { expiresIn: 60 }
  );
}

export async function verifyUploadedObject(key: string) {
  const { HeadObjectCommand } = await import('@aws-sdk/client-s3');
  return s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
}

export async function readUploadedObject(key: string): Promise<Uint8Array> {
  const object = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  if (!object.Body) {
    throw new Error('Uploaded object has no body');
  }
  return object.Body.transformToByteArray();
}

export async function deleteObject(key: string): Promise<void> {
  const { DeleteObjectCommand } = await import('@aws-sdk/client-s3');
  await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

export async function pingStorage(): Promise<void> {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
}
