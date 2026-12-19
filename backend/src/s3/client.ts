import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { S3Config } from "../config";

/** A file (object) in a listing. */
export interface FileEntry {
  /** Full object key within the bucket. */
  key: string;
  /** Base name of the object. */
  name: string;
  size: number;
  /** ISO 8601 timestamp. */
  lastModified: string;
}

/** One page of a folder listing. */
export interface ListResult {
  /** Base names of subfolders (common prefixes). */
  folders: string[];
  files: FileEntry[];
  /** Opaque continuation token for the next page, or null. */
  nextCursor: string | null;
}

/** Metadata about an object from a head request. */
export interface HeadResult {
  key: string;
  size: number;
  lastModified: string;
}

/** Options for {@link listObjects}. */
export interface ListOptions {
  /** Continuation token from a previous page. */
  cursor?: string;
  /** Page size; defaults to the S3 protocol limit of 1000. */
  pageSize?: number;
}

/** Default page size for listings, matching the S3 protocol limit. */
const MAX_KEYS = 1000;

/**
 * Build an S3 client configured for OVHcloud Object Storage.
 *
 * Path-style addressing is always used, which OVHcloud requires. Automatic
 * request checksums are disabled (when_required): the SDK otherwise signs
 * presigned PUT URLs with a CRC32 of the empty body, which the storage
 * provider would reject once the browser sends the real payload.
 *
 * @param s3 - S3 endpoint, region and credentials
 * @returns a configured S3 client
 */
export function createS3Client(s3: S3Config): S3Client {
  return new S3Client({
    region: s3.region,
    endpoint: s3.endpoint,
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    credentials: {
      accessKeyId: s3.accessKeyId,
      secretAccessKey: s3.secretAccessKey,
    },
  });
}

/**
 * Assert that an object key falls within a user's prefix and contains no
 * parent-traversal ("..") segment.
 *
 * @param prefix - the user's normalised prefix
 * @param key - the object key to check
 * @throws {RangeError} when the key is outside the prefix or contains a
 *   ".." segment
 */
export function assertKeyInScope(prefix: string, key: string): void {
  if (!key.startsWith(prefix)) {
    throw new RangeError(
      `Key "${key}" is outside the user's prefix "${prefix}"`,
    );
  }
  if (key.split("/").includes("..")) {
    throw new RangeError(`Key "${key}" contains a ".." segment`);
  }
}

/**
 * Return the base name of a key relative to a listing prefix: the first
 * path segment after the prefix, dropping any trailing slash.
 *
 * @param key - full key
 * @param prefix - listing prefix
 * @returns the base name
 */
function baseName(key: string, prefix: string): string {
  return key.slice(prefix.length).split("/")[0] ?? "";
}

/**
 * List folders and files under a folder within a user's prefix.
 *
 * Folders come from S3 common prefixes (delimiter "/"); files are the
 * objects directly under the folder. Pages are capped at 1000 entries.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the user's normalised prefix
 * @param folder - relative folder within the user's prefix ("" for the root)
 * @param options - pagination options
 * @returns one page of folders and files
 */
export async function listObjects(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  folder: string,
  options?: ListOptions,
): Promise<ListResult> {
  // Normalise the relative folder so the listing prefix always ends with "/".
  const fullPrefix =
    userPrefix + (folder === "" ? "" : folder.replace(/\/+$/, "") + "/");
  const output = await client.send(
    new ListObjectsV2Command({
      Bucket: bucket,
      Prefix: fullPrefix,
      Delimiter: "/",
      MaxKeys: options?.pageSize ?? MAX_KEYS,
      ContinuationToken: options?.cursor,
    }),
  );

  const folders = (output.CommonPrefixes ?? [])
    .map((commonPrefix) => baseName(commonPrefix.Prefix ?? "", fullPrefix))
    .filter((name) => name !== "");
  const files = (output.Contents ?? [])
    .map((object) => ({
      key: object.Key ?? "",
      name: baseName(object.Key ?? "", fullPrefix),
      size: object.Size ?? 0,
      lastModified: (object.LastModified ?? new Date(0)).toISOString(),
    }))
    .filter((file) => file.name !== "");

  return {
    folders,
    files,
    nextCursor: output.IsTruncated
      ? (output.NextContinuationToken ?? null)
      : null,
  };
}

/**
 * Fetch metadata for an object, or null when it does not exist.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the user's normalised prefix
 * @param key - full object key
 * @returns object metadata or null
 * @throws {RangeError} when the key is outside the user's prefix
 */
export async function headObject(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  key: string,
): Promise<HeadResult | null> {
  assertKeyInScope(userPrefix, key);
  try {
    const output = await client.send(
      new HeadObjectCommand({ Bucket: bucket, Key: key }),
    );
    return {
      key,
      size: output.ContentLength ?? 0,
      lastModified: (output.LastModified ?? new Date(0)).toISOString(),
    };
  } catch (error) {
    if (error instanceof Error && error.name === "NotFound") return null;
    throw error;
  }
}

/**
 * Permanently delete an object.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the user's normalised prefix
 * @param key - full object key
 * @throws {RangeError} when the key is outside the user's prefix
 */
export async function deleteObject(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  key: string,
): Promise<void> {
  assertKeyInScope(userPrefix, key);
  await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
}

/**
 * Copy an object to another key in the same bucket (server-side; the
 * body never passes through the app). Metadata and content type are
 * copied with the object. A single copy request handles objects up to
 * 5 GB, the single-PUT ceiling of every upload the app issues.
 *
 * @param client - S3 client
 * @param bucket - bucket holding both keys
 * @param userPrefix - the effective scope prefix both keys must sit under
 * @param fromKey - full key of the existing object
 * @param toKey - full key to write the copy to
 * @throws {RangeError} when either key is outside the prefix
 */
export async function copyObject(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  fromKey: string,
  toKey: string,
): Promise<void> {
  assertKeyInScope(userPrefix, fromKey);
  assertKeyInScope(userPrefix, toKey);
  // CopySource is "bucket/key" and must be URL-encoded; encoding each
  // segment keeps the "/" separators literal.
  const source = `${bucket}/${fromKey.split("/").map(encodeURIComponent).join("/")}`;
  await client.send(
    new CopyObjectCommand({ Bucket: bucket, Key: toKey, CopySource: source }),
  );
}

/**
 * Generate a short-lived presigned GET URL for downloading an object.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the user's normalised prefix
 * @param key - full object key
 * @param expiresInSeconds - URL lifetime in seconds
 * @returns a presigned URL
 * @throws {RangeError} when the key is outside the user's prefix
 */
export async function presignedGetUrl(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  key: string,
  expiresInSeconds: number,
): Promise<string> {
  assertKeyInScope(userPrefix, key);
  return getSignedUrl(
    client,
    new GetObjectCommand({ Bucket: bucket, Key: key }),
    {
      expiresIn: expiresInSeconds,
    },
  );
}

/** Headers signed into a presigned PUT URL, which the upload must send. */
export interface PutUrlConditions {
  /** Content-Type the upload must carry, so it is stored exactly. */
  contentType?: string;
  /** Sign `If-None-Match: *`, so the PUT never replaces an object. */
  ifNoneMatch?: boolean;
}

/**
 * Generate a presigned PUT URL for uploading an object. Without
 * conditions only the host is signed and the uploader picks its own
 * Content-Type (the browser upload). Each condition is signed in as a
 * header the PUT must send verbatim, or the storage refuses it.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the user's normalised prefix
 * @param key - full object key
 * @param expiresInSeconds - URL lifetime in seconds
 * @param conditions - headers to sign into the URL
 * @returns a presigned URL
 * @throws {RangeError} when the key is outside the user's prefix
 * @example
 * // Requires `Content-Type: application/pdf` and `If-None-Match: *`.
 * await presignedPutUrl(client, "bucket", "users/a/", "users/a/x.pdf", 3600, {
 *   contentType: "application/pdf",
 *   ifNoneMatch: true,
 * });
 */
export async function presignedPutUrl(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  key: string,
  expiresInSeconds: number,
  conditions: PutUrlConditions = {},
): Promise<string> {
  assertKeyInScope(userPrefix, key);
  const { contentType, ifNoneMatch } = conditions;
  return getSignedUrl(
    client,
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      ContentType: contentType,
      IfNoneMatch: ifNoneMatch ? "*" : undefined,
    }),
    {
      expiresIn: expiresInSeconds,
      // The presigner leaves Content-Type unsigned by default, which would
      // let the upload store any type.
      signableHeaders:
        contentType === undefined ? undefined : new Set(["content-type"]),
    },
  );
}

/**
 * Report whether a folder exists: true when at least one object (a
 * folder marker or any nested object) sits under the folder key. The
 * probe is recursive (no delimiter) and reads a single key.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the user's normalised prefix
 * @param folderKey - full folder key, ending with "/"
 * @returns true when any object exists under the folder key
 * @throws {RangeError} when the key is outside the user's prefix
 */
export async function folderExists(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  folderKey: string,
): Promise<boolean> {
  assertKeyInScope(userPrefix, folderKey);
  const output = await client.send(
    new ListObjectsV2Command({ Bucket: bucket, Prefix: folderKey, MaxKeys: 1 }),
  );
  return (output.Contents?.length ?? 0) > 0;
}

/**
 * Create a folder by writing a zero-byte marker object at the folder key.
 * S3 has no folders: the marker makes an empty folder appear in its
 * parent's listing (as a common prefix) and is hidden from its own.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the user's normalised prefix
 * @param folderKey - full folder key, ending with "/"
 * @throws {RangeError} when the key is outside the user's prefix
 */
export async function createFolderMarker(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  folderKey: string,
): Promise<void> {
  assertKeyInScope(userPrefix, folderKey);
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: folderKey,
      Body: "",
      ContentLength: 0,
    }),
  );
}

/** An object's bytes and stored content type, from {@link getObject}. */
export interface ObjectBody {
  bytes: Uint8Array;
  /** Stored Content-Type, when the object has one. */
  contentType: string | null;
}

/**
 * Read an object body from an SDK GetObject output. The SDK delivers a
 * stream (with `transformToByteArray`); test and e2e fakes deliver plain
 * strings or byte arrays, so all three are accepted.
 *
 * @param body - the GetObject output's Body member
 * @returns the object bytes
 * @throws {Error} when the body is none of the accepted shapes
 */
export async function readObjectBody(body: unknown): Promise<Uint8Array> {
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (
    typeof body === "object" &&
    body !== null &&
    "transformToByteArray" in body &&
    typeof body.transformToByteArray === "function"
  ) {
    const bytes: unknown = await body.transformToByteArray();
    if (bytes instanceof Uint8Array) return bytes;
  }
  throw new Error("Unsupported S3 object body");
}

/**
 * Download an object's bytes. Callers bound the size first (via
 * {@link headObject}): the whole body is buffered in memory.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the effective scope prefix the key must sit under
 * @param key - full object key
 * @returns the bytes and stored content type
 * @throws {RangeError} when the key is outside the prefix
 */
export async function getObject(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  key: string,
): Promise<ObjectBody> {
  assertKeyInScope(userPrefix, key);
  const output = await client.send(
    new GetObjectCommand({ Bucket: bucket, Key: key }),
  );
  return {
    bytes: await readObjectBody(output.Body),
    contentType: output.ContentType ?? null,
  };
}

/**
 * Write (create or replace) an object with the given bytes and content
 * type in a single PUT.
 *
 * @param client - S3 client
 * @param bucket - bucket name
 * @param userPrefix - the effective scope prefix the key must sit under
 * @param key - full object key
 * @param body - object bytes
 * @param contentType - Content-Type to store
 * @throws {RangeError} when the key is outside the prefix
 */
export async function putObject(
  client: S3Client,
  bucket: string,
  userPrefix: string,
  key: string,
  body: Uint8Array,
  contentType: string,
): Promise<void> {
  assertKeyInScope(userPrefix, key);
  await client.send(
    new PutObjectCommand({
      Bucket: bucket,
      Key: key,
      Body: body,
      ContentLength: body.length,
      ContentType: contentType,
    }),
  );
}
