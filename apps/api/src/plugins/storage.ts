import {
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageEnv } from '../config/env.js';

export class StorageUnavailable extends Error {
  constructor(cause: unknown) {
    super('Photo storage did not answer', { cause });
  }
}

export interface Storage {
  signUpload(
    key: string,
    contentType: string,
    bytes: number,
  ): Promise<{ url: string; headers: Record<string, string> }>;
  look(key: string): Promise<{ contentType: string; bytes: number } | null>;
  remove(key: string): Promise<void>;
  publicUrl(key: string): string;
}

const timeoutMs = 5000;
const linkSeconds = 600;

export function createStorage(env: StorageEnv): Storage {
  const client = (endpoint: string) =>
    new S3Client({
      endpoint,
      region: env.region,
      forcePathStyle: true,
      credentials: { accessKeyId: env.key, secretAccessKey: env.secret },
      // Otherwise the SDK adds checksum headers a browser cannot compute ahead of the upload.
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      maxAttempts: 1,
    });
  const api = client(env.endpoint);
  const signer = client(env.uploadEndpoint);

  async function send<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
    try {
      return await run(AbortSignal.timeout(timeoutMs));
    } catch (error) {
      throw new StorageUnavailable(error);
    }
  }

  return {
    async signUpload(key, contentType, bytes) {
      const command = new PutObjectCommand({
        Bucket: env.bucket,
        Key: key,
        ContentType: contentType,
        ContentLength: bytes,
        ACL: 'public-read',
      });
      // The type and size are signed as headers; the ACL travels in the signed query, so the browser
      // only has to send the type.
      const url = await getSignedUrl(signer, command, {
        expiresIn: linkSeconds,
        signableHeaders: new Set(['content-type', 'content-length']),
      });
      return { url, headers: { 'content-type': contentType } };
    },

    async look(key) {
      try {
        const head = await api.send(new HeadObjectCommand({ Bucket: env.bucket, Key: key }), {
          abortSignal: AbortSignal.timeout(timeoutMs),
        });
        return { contentType: head.ContentType ?? '', bytes: head.ContentLength ?? 0 };
      } catch (error) {
        if (error instanceof S3ServiceException && error.$metadata.httpStatusCode === 404) {
          return null;
        }
        throw new StorageUnavailable(error);
      }
    },

    async remove(key) {
      await send((abortSignal) =>
        api.send(new DeleteObjectCommand({ Bucket: env.bucket, Key: key }), { abortSignal }),
      );
    },

    publicUrl(key) {
      return `${env.mediaBaseUrl}/${key}`;
    },
  };
}
