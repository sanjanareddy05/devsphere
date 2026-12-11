import { ALLOWED_CONTENT_TYPES } from './fileSchemas';

export type AllowedContentType = typeof ALLOWED_CONTENT_TYPES[number];

export function matchesFileContentType(
  bytes: Uint8Array,
  contentType: string
): contentType is AllowedContentType {
  switch (contentType) {
    case 'image/png':
      return startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/jpeg':
      return startsWith(bytes, [0xff, 0xd8, 0xff]);
    case 'image/gif':
      return startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61])
        || startsWith(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    case 'image/webp':
      return startsWith(bytes, [0x52, 0x49, 0x46, 0x46])
        && matchesAt(bytes, 8, [0x57, 0x45, 0x42, 0x50]);
    case 'image/bmp':
      return startsWith(bytes, [0x42, 0x4d]);
    case 'image/avif':
      return matchesAt(bytes, 4, [0x66, 0x74, 0x79, 0x70])
        && (matchesAt(bytes, 8, [0x61, 0x76, 0x69, 0x66])
          || matchesAt(bytes, 8, [0x61, 0x76, 0x69, 0x73]));
    case 'application/pdf':
      return containsAtStart(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d], 1024);
    case 'text/plain':
      return isUtf8Text(bytes);
    default:
      return false;
  }
}

function startsWith(bytes: Uint8Array, signature: number[]): boolean {
  return matchesAt(bytes, 0, signature);
}

function matchesAt(bytes: Uint8Array, offset: number, signature: number[]): boolean {
  return signature.every((value, index) => bytes[offset + index] === value);
}

function containsAtStart(bytes: Uint8Array, signature: number[], maxOffset: number): boolean {
  const end = Math.min(maxOffset, bytes.length - signature.length);
  for (let offset = 0; offset <= end; offset += 1) {
    if (matchesAt(bytes, offset, signature)) return true;
  }
  return false;
}

function isUtf8Text(bytes: Uint8Array): boolean {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);
  } catch {
    return false;
  }
}
