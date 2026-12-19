/**
 * The MCP drive tools: `list_spaces`, `list_folder`, `search`,
 * `read_file`, `create_folder`, `write_file`, `move_file`,
 * `create_share_link`, `get_download_url` and `get_upload_url`, exposing
 * the signed-in user's own space and the folders shared with them.
 *
 * Every tool addresses storage as a `space` (`"own"` or
 * `"shared:<shareId>"`, resolved through the same resolver as
 * `/api/files`) plus a path relative to that space's root, validated by
 * `mcp/paths.ts` before any key is composed (constitution IV). Listing,
 * search, folder creation and moves run the shared implementations in
 * `fileOps.ts`. The two URL tools move file bytes outside the
 * conversation: they hand out presigned storage URLs for one object, so
 * files of any size can be transferred by a client that can make HTTP
 * requests. Failures are tool results with `isError: true` and a
 * message the model can act on.
 */
import type { S3Client } from "@aws-sdk/client-s3";
import type { Database } from "bun:sqlite";
import type { AppConfig } from "../config";
import type { ShareLinkLifetime, User } from "../db/repository";
import {
  createShareLink,
  getUserById,
  listSharesByRecipient,
} from "../db/repository";
import {
  createFolder,
  listFolder,
  moveFile,
  resolveSpaceValue,
  searchFiles,
} from "../fileOps";
import {
  folderExists,
  getObject,
  headObject,
  presignedGetUrl,
  presignedPutUrl,
  putObject,
} from "../s3/client";
import type { ResolvedScope } from "../scope";
import { resolveSpace } from "../scope";
import { extensionOf, extractText, extractable } from "../search/extract";
import {
  folderPrefix,
  parseFilePath,
  parseFolderPath,
  splitPath,
} from "./paths";
import type { ToolDefinition, ToolResult } from "./protocol";

/** Everything a tool call needs: the caller and the server's resources. */
export interface ToolContext {
  db: Database;
  s3Client: S3Client;
  config: AppConfig;
  /** The signed-in user the access token belongs to. */
  user: User;
}

/** Characters of text returned per `read_file` call. */
export const READ_PAGE_CHARS = 100_000;

/** Maximum size of `write_file` content in bytes, after decoding (10 MiB). */
export const WRITE_MAX_BYTES = 10 * 1024 * 1024;

/** Lifetime of `get_download_url` and `get_upload_url` URLs (1 hour). */
const TRANSFER_URL_TTL_SECONDS = 60 * 60;

/** Placeholder for the local file in `get_upload_url`'s curl command. */
const UPLOAD_FILE_PLACEHOLDER = "LOCAL_FILE";

/** Folder listing page size (the S3 protocol limit). */
const LIST_PAGE_SIZE = 1000;

/** Share-link lifetimes `create_share_link` accepts, as in the web app. */
const SHARE_LINK_LIFETIMES: readonly ShareLinkLifetime[] = [
  "1h",
  "24h",
  "7d",
  "30d",
];

/** Share-link lifetime when `expiresIn` is omitted (the web app's default). */
const SHARE_LINK_DEFAULT_LIFETIME: ShareLinkLifetime = "7d";

/** Instructions returned by `initialize`. */
export const SERVER_INSTRUCTIONS =
  "JiveDrive gives you access to the signed-in user's file storage. " +
  'Storage is divided into spaces: "own" is the user\'s own drive, and ' +
  '"shared:<shareId>" is a folder another user shared with them; call ' +
  "list_spaces to discover them. Every tool that takes a space defaults " +
  'to "own". Paths are relative to the space root, use "/" separators, ' +
  'never start with "/", and use "" for the root folder. Use list_folder ' +
  "to browse and search to find files by name or content, then read_file " +
  "to read them. You can create folders, write files of any type (text " +
  "as-is, binary as base64; refused if the file exists unless overwrite " +
  "is true), move files between " +
  "folders of the same space and create share links: public links to " +
  "one file that anyone can open without signing in until they expire. " +
  "For files too large to pass through the conversation, and when you " +
  "can make HTTP requests (e.g. curl in a shell), get_download_url and " +
  "get_upload_url return temporary URLs that transfer the bytes " +
  "directly to or from storage. You cannot delete files.";

/** The `space` argument schema shared by most tools. */
const SPACE_SCHEMA = {
  type: "string",
  description:
    'Space to operate in: "own" (default) or "shared:<shareId>" from list_spaces.',
};

/** Annotations for tools that only read. */
const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

/** Every tool's definition, in listing order. */
export const TOOL_DEFINITIONS: readonly ToolDefinition[] = [
  {
    name: "list_spaces",
    title: "List spaces",
    description:
      "List the spaces you can access: your own drive and every folder shared with you (with who shared it).",
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "list_folder",
    title: "List folder",
    description:
      "List the subfolders and files directly inside a folder. Returns at most 1000 entries per call; pass nextCursor back as cursor for the next page.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_SCHEMA,
        path: {
          type: "string",
          description:
            'Folder path relative to the space root; "" (default) is the root.',
        },
        cursor: {
          type: "string",
          description:
            "nextCursor from a previous call, to continue the listing.",
        },
      },
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "search",
    title: "Search files",
    description:
      "Search your drive and every folder shared with you for folders and files by name, and for files by indexed text content (queries of 3+ characters). Returns at most 50 results; newly written files appear after the next background index scan.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Text to search for (1–200 characters).",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "read_file",
    title: "Read file",
    description: `Read a file. Text files, PDFs and Word (.docx) documents are returned as text, ${READ_PAGE_CHARS} characters per call; when truncated, call again with the offset given at the end. PNG, JPEG, GIF and WebP images are returned as images. Other binary files cannot be read.`,
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_SCHEMA,
        path: {
          type: "string",
          description: "File path relative to the space root.",
        },
        offset: {
          type: "integer",
          minimum: 0,
          description:
            "Character offset to start reading text from (default 0).",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "create_folder",
    title: "Create folder",
    description:
      "Create a new, empty folder. Its parent folder must already exist; an existing folder is never replaced.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_SCHEMA,
        path: {
          type: "string",
          description:
            "Path of the folder to create, relative to the space root.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "write_file",
    title: "Write file",
    description:
      'Write a file of any type (at most 10 MiB). Send text as-is (encoding "text", the default) or any bytes as base64 (encoding "base64"), e.g. images, PDFs, spreadsheets or archives. The Content-Type is guessed from the extension unless contentType is given. The parent folder must already exist. An existing file is refused unless overwrite is true, in which case it is replaced.',
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_SCHEMA,
        path: {
          type: "string",
          description: "File path relative to the space root.",
        },
        content: {
          type: "string",
          description:
            'The file\'s content: UTF-8 text, or standard padded base64 when encoding is "base64".',
        },
        encoding: {
          type: "string",
          enum: ["text", "base64"],
          description:
            'How content is encoded: "text" (default) or "base64" for binary files.',
        },
        contentType: {
          type: "string",
          description:
            'Media type to store, e.g. "image/png" (default: guessed from the file extension).',
        },
        overwrite: {
          type: "boolean",
          description: "Replace an existing file (default false).",
        },
      },
      required: ["path", "content"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "move_file",
    title: "Move file",
    description:
      "Move a file into another existing folder of the same space, keeping its name. Refused if a file with that name already exists there. Share links and search entries follow the file.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_SCHEMA,
        path: {
          type: "string",
          description: "Path of the file to move, relative to the space root.",
        },
        toFolder: {
          type: "string",
          description:
            'Destination folder relative to the space root; "" is the root.',
        },
      },
      required: ["path", "toFolder"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: "create_share_link",
    title: "Create share link",
    description:
      "Create a public link to one file. Anyone with the link can download the file without signing in until it expires; it cannot be revoked early, so only create one when the user wants the file shared. Creating a link again for the same file and lifetime returns the existing link.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_SCHEMA,
        path: {
          type: "string",
          description: "File path relative to the space root.",
        },
        expiresIn: {
          type: "string",
          enum: SHARE_LINK_LIFETIMES,
          description: `How long the link works: ${SHARE_LINK_LIFETIMES.join(", ")} (default ${SHARE_LINK_DEFAULT_LIFETIME}).`,
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: "get_download_url",
    title: "Get download URL",
    description:
      "Get a temporary URL to download a file of any size or type directly from storage, for when you can make HTTP requests (e.g. curl in a shell); the file's bytes never pass through this conversation. The URL works for 1 hour: run the returned curl command or send a GET to url. Use read_file instead to read a file's content here.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_SCHEMA,
        path: {
          type: "string",
          description: "File path relative to the space root.",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: READ_ONLY,
  },
  {
    name: "get_upload_url",
    title: "Get upload URL",
    description: `Get a temporary URL to upload a file of any type, up to 5 GiB, directly to storage, for when you can make HTTP requests (e.g. curl in a shell); the file's bytes never pass through this conversation. Within 1 hour, send the file as the body of an HTTP PUT to url with exactly the returned headers: the returned curl command does this once ${UPLOAD_FILE_PLACEHOLDER} is replaced with the local file's path. The Content-Type is guessed from the extension unless contentType is given. The parent folder must already exist. An existing file is refused unless overwrite is true; without overwrite, the upload also fails (HTTP 412) if a file with that name appears before it is sent. Use write_file instead for small content you already have here.`,
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_SCHEMA,
        path: {
          type: "string",
          description: "File path relative to the space root.",
        },
        contentType: {
          type: "string",
          description:
            'Media type to store, e.g. "video/mp4" (default: guessed from the file extension).',
        },
        overwrite: {
          type: "boolean",
          description: "Allow replacing an existing file (default false).",
        },
      },
      required: ["path"],
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
];

/** A tool failure the model can act on. */
function toolError(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}

/** A structured tool success, also rendered as pretty JSON text. */
function toolSuccess(result: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
    structuredContent: result,
  };
}

/**
 * Resolve the `space` argument for the caller.
 *
 * @param ctx - tool context
 * @param raw - the argument value (undefined means "own")
 * @returns the scope, or a tool error
 */
function resolveSpaceArg(
  ctx: ToolContext,
  raw: unknown,
): ResolvedScope | ToolResult {
  if (raw !== undefined && typeof raw !== "string") {
    return toolError('space must be a string: "own" or "shared:<shareId>"');
  }
  const resolved = resolveSpaceValue(ctx.db, ctx.user, raw);
  return resolved.ok ? resolved.value : toolError(resolved.message);
}

/**
 * Whether a folder exists in a scope; the root always does.
 *
 * @param ctx - tool context
 * @param scope - effective scope
 * @param folder - validated folder path ("" for the root)
 * @returns true when the folder exists
 */
async function scopeFolderExists(
  ctx: ToolContext,
  scope: ResolvedScope,
  folder: string,
): Promise<boolean> {
  if (folder === "") return true;
  return folderExists(
    ctx.s3Client,
    scope.bucket,
    scope.prefix,
    scope.prefix + folder + "/",
  );
}

/**
 * The tool error for a file path with no object: a folder is named as
 * such, anything else is not found.
 *
 * @param ctx - tool context
 * @param scope - effective scope
 * @param path - validated file path
 * @returns the tool error
 */
async function missingFileError(
  ctx: ToolContext,
  scope: ResolvedScope,
  path: string,
): Promise<ToolResult> {
  if (await scopeFolderExists(ctx, scope, path)) {
    return toolError(
      `"${path}" is a folder; use list_folder to see its contents`,
    );
  }
  return toolError(`File not found: "${path}"`);
}

/** `list_spaces`: the own space plus every resolvable incoming share. */
function listSpaces(ctx: ToolContext): ToolResult {
  const spaces: Array<Record<string, string>> = [
    { space: "own", name: "My drive" },
  ];
  for (const share of listSharesByRecipient(ctx.db, ctx.user.id)) {
    if (
      resolveSpace(ctx.db, ctx.user, { kind: "shared", shareId: share.id }) ===
      null
    ) {
      continue;
    }
    const owner = getUserById(ctx.db, share.ownerUserId);
    if (owner === null) continue;
    spaces.push({
      space: `shared:${share.id}`,
      name: splitPath(share.folder.replace(/\/$/, "")).name,
      sharedBy: owner.username,
    });
  }
  return toolSuccess({ spaces });
}

/** `list_folder`: one page of a folder, with space-relative paths. */
async function listFolderTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const folder = parseFolderPath(args.path);
  if (!folder.ok) return toolError(folder.error);
  if (args.cursor !== undefined && typeof args.cursor !== "string") {
    return toolError("cursor must be a string");
  }
  const scope = resolveSpaceArg(ctx, args.space);
  if ("content" in scope) return scope;
  const prefix = folderPrefix(folder.path);
  const listed = await listFolder(ctx.s3Client, scope, prefix, {
    cursor: args.cursor,
    pageSize: LIST_PAGE_SIZE,
  });
  if (!listed.ok) return toolError(listed.message);
  const page = listed.value;
  if (
    args.cursor === undefined &&
    page.folders.length === 0 &&
    page.files.length === 0 &&
    !(await scopeFolderExists(ctx, scope, folder.path))
  ) {
    return toolError(`Folder not found: "${folder.path}"`);
  }
  return toolSuccess({
    path: prefix,
    folders: page.folders.map((name) => ({ name, path: prefix + name + "/" })),
    files: page.files.map((file) => ({
      name: file.name,
      path: file.key.slice(scope.prefix.length),
      size: file.size,
      lastModified: file.lastModified,
    })),
    ...(page.nextCursor === null ? {} : { nextCursor: page.nextCursor }),
  });
}

/**
 * `search`: the `/api/files/search` results, each carrying a
 * space-relative `path` usable with the other tools (folders end in "/")
 * and its parent `folder`.
 */
function searchTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): ToolResult {
  if (typeof args.query !== "string") {
    return toolError("query is required and must be a string");
  }
  const searched = searchFiles(ctx.db, ctx.user, args.query);
  if (!searched.ok) return toolError(searched.message);
  const results = searched.value.results.map((result) => ({
    name: result.name,
    path:
      result.space === "own" && result.match !== "folder"
        ? result.key.slice(ctx.user.prefix.length)
        : result.key,
    folder: result.path,
    space: result.space,
    ...(result.sharedBy === undefined ? {} : { sharedBy: result.sharedBy }),
    match: result.match,
    ...(result.snippet === undefined ? {} : { snippet: result.snippet }),
  }));
  return toolSuccess({ results, capped: searched.value.capped });
}

/** Image MIME types returned as image content, by extension. */
const IMAGE_TYPES_BY_EXTENSION: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};

/**
 * The image MIME type of an object, from its stored content type or,
 * failing that, its extension; null when it is not a supported image.
 *
 * @param contentType - stored Content-Type, if any
 * @param ext - lowercased file extension
 * @returns the image MIME type, or null
 */
function imageMimeType(contentType: string | null, ext: string): string | null {
  const stored = contentType?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (Object.values(IMAGE_TYPES_BY_EXTENSION).includes(stored)) return stored;
  return IMAGE_TYPES_BY_EXTENSION[ext] ?? null;
}

/**
 * Decode bytes as text only if they are valid UTF-8 without NUL bytes;
 * null for anything that looks binary.
 *
 * @param bytes - object body
 * @returns the text, or null
 */
function decodeStrictText(bytes: Uint8Array): string | null {
  if (bytes.includes(0)) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/**
 * One page of text from `offset`, with the truncation footer when more
 * remains. A page never ends between the halves of a surrogate pair.
 *
 * @param text - the whole text
 * @param offset - validated start offset (≤ text length)
 * @returns the page text
 */
function textPage(text: string, offset: number): string {
  const total = text.length;
  let end = Math.min(offset + READ_PAGE_CHARS, total);
  const last = text.charCodeAt(end - 1);
  if (end < total && end - 1 > offset && last >= 0xd800 && last <= 0xdbff) {
    end -= 1;
  }
  const page = text.slice(offset, end);
  if (end >= total) return page;
  return `${page}\n\n[Truncated: showing characters ${offset}–${end} of ${total}. Call read_file with offset=${end} to continue.]`;
}

/** `read_file`: text (paged), extracted PDF/DOCX text, or an image. */
async function readFileTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const file = parseFilePath(args.path);
  if (!file.ok) return toolError(file.error);
  const offset = args.offset ?? 0;
  if (typeof offset !== "number" || !Number.isInteger(offset) || offset < 0) {
    return toolError("offset must be a non-negative integer");
  }
  const scope = resolveSpaceArg(ctx, args.space);
  if ("content" in scope) return scope;
  const path = file.path;
  const key = scope.prefix + path;
  const max = ctx.config.searchIndexMaxBytes;

  const head = await headObject(ctx.s3Client, scope.bucket, scope.prefix, key);
  if (head === null) return missingFileError(ctx, scope, path);
  const tooLarge = (size: number) =>
    toolError(
      `"${path}" is too large to read (${size} bytes; the limit is ${max} bytes)`,
    );
  if (head.size > max) return tooLarge(head.size);

  const { bytes, contentType } = await getObject(
    ctx.s3Client,
    scope.bucket,
    scope.prefix,
    key,
  );
  if (bytes.length > max) return tooLarge(bytes.length);
  const { name } = splitPath(path);
  const ext = extensionOf(name);

  const mimeType = imageMimeType(contentType, ext);
  if (mimeType !== null) {
    return {
      content: [
        {
          type: "image",
          data: Buffer.from(bytes).toString("base64"),
          mimeType,
        },
      ],
    };
  }

  let text: string | null;
  if (ext === "pdf" || ext === "docx") {
    text = await extractText(bytes, name);
    if (text === null) {
      return toolError(
        `Could not extract text from "${path}" (the document may be corrupt or password-protected)`,
      );
    }
  } else if (extractable(name)) {
    text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } else {
    text = decodeStrictText(bytes);
    if (text === null) {
      return toolError(
        `"${path}" is a binary file (${contentType ?? "unknown type"}) and cannot be read; only text, PDF, DOCX and PNG/JPEG/GIF/WebP images are supported`,
      );
    }
  }
  if (offset > text.length) {
    return toolError(
      `offset ${offset} is beyond the end of the text (${text.length} characters)`,
    );
  }
  return { content: [{ type: "text", text: textPage(text, offset) }] };
}

/** `create_folder`: create a folder whose parent exists. */
async function createFolderTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const folder = parseFolderPath(args.path);
  if (!folder.ok) return toolError(folder.error);
  if (folder.path === "") {
    return toolError("path is required: the folder to create");
  }
  const scope = resolveSpaceArg(ctx, args.space);
  if ("content" in scope) return scope;
  const { parent, name } = splitPath(folder.path);
  if (!(await scopeFolderExists(ctx, scope, parent))) {
    return toolError(`The parent folder "${parent}" does not exist`);
  }
  const created = await createFolder(
    ctx.s3Client,
    scope,
    folderPrefix(parent),
    name,
  );
  if (!created.ok) return toolError(created.message);
  return toolSuccess({ name: created.value.name, path: created.value.prefix });
}

/** Content types guessed for written files, by lowercased extension. */
const CONTENT_TYPES_BY_EXTENSION: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  xml: "application/xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  svg: "image/svg+xml",
  ics: "text/calendar",
  rtf: "application/rtf",
  pdf: "application/pdf",
  doc: "application/msword",
  xls: "application/vnd.ms-excel",
  ppt: "application/vnd.ms-powerpoint",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
  epub: "application/epub+zip",
  ...IMAGE_TYPES_BY_EXTENSION,
  avif: "image/avif",
  bmp: "image/bmp",
  heic: "image/heic",
  ico: "image/vnd.microsoft.icon",
  tif: "image/tiff",
  tiff: "image/tiff",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  flac: "audio/flac",
  mp4: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  zip: "application/zip",
  gz: "application/gzip",
  tar: "application/x-tar",
  "7z": "application/x-7z-compressed",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
  otf: "font/otf",
  wasm: "application/wasm",
};

/**
 * The media type guessed from a file name's extension. Only the table's
 * own keys count, so `x.constructor` or `x.__proto__` is unknown.
 *
 * @param name - the file's base name
 * @returns the media type, or undefined for an unknown extension
 */
function guessContentType(name: string): string | undefined {
  const ext = extensionOf(name);
  return Object.hasOwn(CONTENT_TYPES_BY_EXTENSION, ext)
    ? CONTENT_TYPES_BY_EXTENSION[ext]
    : undefined;
}

/** Longest `contentType` argument the writing tools accept, in characters. */
const CONTENT_TYPE_MAX_LENGTH = 255;

/**
 * A media type as RFC 9110 defines it: `type/subtype` tokens with optional
 * `; name=value` parameters (token or quoted-string values). Rejecting
 * anything else keeps control characters out of the stored header.
 */
const CONTENT_TYPE_PATTERN =
  /^[!#$%&'*+.^_`|~0-9A-Za-z-]+\/[!#$%&'*+.^_`|~0-9A-Za-z-]+(?:[ \t]*;[ \t]*[!#$%&'*+.^_`|~0-9A-Za-z-]+=(?:[!#$%&'*+.^_`|~0-9A-Za-z-]+|"(?:[\t\x20-\x21\x23-\x5b\x5d-\x7e]|\\[\t\x20-\x7e])*"))*$/;

/**
 * Validate an optional `contentType` argument.
 *
 * @param raw - the argument value
 * @returns a tool error, or null when it is absent or a valid media type
 */
function contentTypeError(raw: unknown): ToolResult | null {
  if (
    raw === undefined ||
    (typeof raw === "string" &&
      raw.length <= CONTENT_TYPE_MAX_LENGTH &&
      CONTENT_TYPE_PATTERN.test(raw))
  ) {
    return null;
  }
  return toolError(
    `contentType must be a media type such as "image/png" or "text/html; charset=utf-8" (at most ${CONTENT_TYPE_MAX_LENGTH} characters)`,
  );
}

/**
 * Quote a value as one POSIX shell word.
 *
 * @param value - any string
 * @returns the value in single quotes, embedded quotes escaped
 */
function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Decode `write_file` content into the bytes to store. Base64 must be
 * canonical standard-alphabet base64 (padded, no whitespace): anything
 * that does not re-encode to itself is refused rather than decoded
 * leniently into bytes the assistant did not mean.
 *
 * @param content - the `content` argument
 * @param encoding - `"text"` (UTF-8) or `"base64"`
 * @returns the bytes, or an error message
 */
function decodeContent(
  content: string,
  encoding: "text" | "base64",
): { ok: true; bytes: Uint8Array } | { ok: false; error: string } {
  if (encoding === "text") {
    const bytes = new TextEncoder().encode(content);
    if (bytes.length > WRITE_MAX_BYTES) {
      return {
        ok: false,
        error: `content is ${bytes.length} bytes of UTF-8; the limit is 10 MiB (${WRITE_MAX_BYTES} bytes)`,
      };
    }
    return { ok: true, bytes };
  }
  const bytes = Buffer.from(content, "base64");
  if (bytes.toString("base64") !== content) {
    return {
      ok: false,
      error:
        "content is not valid base64: use the standard alphabet (A-Z, a-z, 0-9, +, /) with = padding and no whitespace",
    };
  }
  if (bytes.length > WRITE_MAX_BYTES) {
    return {
      ok: false,
      error: `content decodes to ${bytes.length} bytes; the limit is 10 MiB (${WRITE_MAX_BYTES} bytes)`,
    };
  }
  return { ok: true, bytes };
}

/**
 * `write_file`: write UTF-8 text or base64-encoded bytes, refusing
 * existing files unless asked. The stored Content-Type is the explicit
 * `contentType` verbatim, or else guessed from the extension (with
 * `; charset=utf-8` for text writes), falling back to `text/plain` for
 * text and `application/octet-stream` for base64.
 */
async function writeFileTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const file = parseFilePath(args.path);
  if (!file.ok) return toolError(file.error);
  if (typeof args.content !== "string") {
    return toolError("content is required and must be a string");
  }
  const encoding = args.encoding ?? "text";
  if (encoding !== "text" && encoding !== "base64") {
    return toolError('encoding must be "text" or "base64"');
  }
  const badContentType = contentTypeError(args.contentType);
  if (badContentType !== null) return badContentType;
  const contentType = args.contentType as string | undefined;
  const overwrite = args.overwrite ?? false;
  if (typeof overwrite !== "boolean") {
    return toolError("overwrite must be a boolean");
  }
  const decoded = decodeContent(args.content, encoding);
  if (!decoded.ok) return toolError(decoded.error);
  const bytes = decoded.bytes;
  const scope = resolveSpaceArg(ctx, args.space);
  if ("content" in scope) return scope;
  const path = file.path;
  const { parent, name } = splitPath(path);
  if (!(await scopeFolderExists(ctx, scope, parent))) {
    return toolError(`The parent folder "${parent}" does not exist`);
  }
  const key = scope.prefix + path;
  const existing = await headObject(
    ctx.s3Client,
    scope.bucket,
    scope.prefix,
    key,
  );
  if (existing !== null && !overwrite) {
    return toolError(
      `A file named "${name}" already exists at "${path}"; pass overwrite: true to replace it`,
    );
  }
  const guessed = guessContentType(name);
  const storedType =
    contentType ??
    (encoding === "text"
      ? `${guessed ?? "text/plain"}; charset=utf-8`
      : (guessed ?? "application/octet-stream"));
  await putObject(
    ctx.s3Client,
    scope.bucket,
    scope.prefix,
    key,
    bytes,
    storedType,
  );
  return toolSuccess({ path, size: bytes.length });
}

/** `move_file`: the `/api/files/move` semantics, into an existing folder. */
async function moveFileTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const file = parseFilePath(args.path);
  if (!file.ok) return toolError(file.error);
  if (args.toFolder === undefined) {
    return toolError('toFolder is required ("" for the space root)');
  }
  const toFolder = parseFolderPath(args.toFolder, "toFolder");
  if (!toFolder.ok) return toolError(toFolder.error);
  const scope = resolveSpaceArg(ctx, args.space);
  if ("content" in scope) return scope;
  if (!(await scopeFolderExists(ctx, scope, toFolder.path))) {
    return toolError(
      `The destination folder "${toFolder.path}" does not exist`,
    );
  }
  const moved = await moveFile(
    ctx.s3Client,
    ctx.db,
    scope,
    scope.prefix + file.path,
    folderPrefix(toFolder.path),
  );
  if (!moved.ok) return toolError(moved.message);
  return toolSuccess({ path: moved.value.toKey.slice(scope.prefix.length) });
}

/**
 * `create_share_link`: the `/api/files/share-url` semantics for one
 * existing file. The link belongs to the caller (also for a file in a
 * shared space) and is deduplicated per caller, file and lifetime.
 */
async function createShareLinkTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const file = parseFilePath(args.path);
  if (!file.ok) return toolError(file.error);
  const expiresIn =
    args.expiresIn === undefined ? SHARE_LINK_DEFAULT_LIFETIME : args.expiresIn;
  if (!(SHARE_LINK_LIFETIMES as readonly unknown[]).includes(expiresIn)) {
    return toolError(
      `expiresIn must be one of ${SHARE_LINK_LIFETIMES.join(", ")}`,
    );
  }
  const scope = resolveSpaceArg(ctx, args.space);
  if ("content" in scope) return scope;
  const key = scope.prefix + file.path;
  const head = await headObject(ctx.s3Client, scope.bucket, scope.prefix, key);
  if (head === null) return missingFileError(ctx, scope, file.path);
  // The row stores the resolved bucket and key, so the anonymous /s route
  // serves it without re-deriving scope; headObject has already asserted
  // the key lies inside the scope.
  const link = createShareLink(ctx.db, {
    ownerUserId: ctx.user.id,
    bucket: scope.bucket,
    objectKey: key,
    expiresIn: expiresIn as ShareLinkLifetime,
  });
  return toolSuccess({
    url: `${ctx.config.publicOrigin}/s/${link.token}`,
    expiresAt: link.expiresAt,
  });
}

/**
 * `get_download_url`: a presigned GET URL for one existing file, with its
 * size and a ready curl command.
 */
async function getDownloadUrlTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const file = parseFilePath(args.path);
  if (!file.ok) return toolError(file.error);
  const scope = resolveSpaceArg(ctx, args.space);
  if ("content" in scope) return scope;
  const path = file.path;
  const key = scope.prefix + path;
  const head = await headObject(ctx.s3Client, scope.bucket, scope.prefix, key);
  if (head === null) return missingFileError(ctx, scope, path);
  // Taken before signing, so it never reports a later time than the URL's.
  const expiresAt = new Date(
    Date.now() + TRANSFER_URL_TTL_SECONDS * 1000,
  ).toISOString();
  const url = await presignedGetUrl(
    ctx.s3Client,
    scope.bucket,
    scope.prefix,
    key,
    TRANSFER_URL_TTL_SECONDS,
  );
  return toolSuccess({
    path,
    size: head.size,
    url,
    expiresAt,
    curl: `curl -fsS -o ${shellQuote(splitPath(path).name)} ${shellQuote(url)}`,
  });
}

/**
 * `get_upload_url`: a presigned PUT URL for one file whose parent exists,
 * with its Content-Type signed in. Unless `overwrite` is set, an existing
 * file is refused now and `If-None-Match: *` is signed in, so storage
 * also refuses a file that appears before the upload is sent.
 */
async function getUploadUrlTool(
  ctx: ToolContext,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const file = parseFilePath(args.path);
  if (!file.ok) return toolError(file.error);
  const badContentType = contentTypeError(args.contentType);
  if (badContentType !== null) return badContentType;
  const overwrite = args.overwrite ?? false;
  if (typeof overwrite !== "boolean") {
    return toolError("overwrite must be a boolean");
  }
  const scope = resolveSpaceArg(ctx, args.space);
  if ("content" in scope) return scope;
  const path = file.path;
  const { parent, name } = splitPath(path);
  if (!(await scopeFolderExists(ctx, scope, parent))) {
    return toolError(`The parent folder "${parent}" does not exist`);
  }
  const key = scope.prefix + path;
  const existing = await headObject(
    ctx.s3Client,
    scope.bucket,
    scope.prefix,
    key,
  );
  if (existing !== null && !overwrite) {
    return toolError(
      `A file named "${name}" already exists at "${path}"; pass overwrite: true to replace it`,
    );
  }
  const contentType =
    (args.contentType as string | undefined) ??
    guessContentType(name) ??
    "application/octet-stream";
  const headers: Record<string, string> = { "Content-Type": contentType };
  if (!overwrite) headers["If-None-Match"] = "*";
  const expiresAt = new Date(
    Date.now() + TRANSFER_URL_TTL_SECONDS * 1000,
  ).toISOString();
  const url = await presignedPutUrl(
    ctx.s3Client,
    scope.bucket,
    scope.prefix,
    key,
    TRANSFER_URL_TTL_SECONDS,
    { contentType, ifNoneMatch: !overwrite },
  );
  const headerArgs = Object.entries(headers)
    .map(([header, value]) => ` -H ${shellQuote(`${header}: ${value}`)}`)
    .join("");
  return toolSuccess({
    path,
    url,
    headers,
    expiresAt,
    curl: `curl -fsS -T ${UPLOAD_FILE_PLACEHOLDER}${headerArgs} ${shellQuote(url)}`,
  });
}

/** Tool implementations by name. */
const HANDLERS: Record<
  string,
  (
    ctx: ToolContext,
    args: Record<string, unknown>,
  ) => ToolResult | Promise<ToolResult>
> = {
  list_spaces: listSpaces,
  list_folder: listFolderTool,
  search: searchTool,
  read_file: readFileTool,
  create_folder: createFolderTool,
  write_file: writeFileTool,
  move_file: moveFileTool,
  create_share_link: createShareLinkTool,
  get_download_url: getDownloadUrlTool,
  get_upload_url: getUploadUrlTool,
};

/**
 * Run one tool for the signed-in user. Unknown names are the caller's
 * concern (the dispatcher rejects them as invalid params). Storage
 * failures become tool errors rather than protocol errors, so the model
 * can retry; scope violations (RangeError from the S3 scope assertion)
 * are reported as such and never reach S3.
 *
 * @param ctx - the caller and server resources
 * @param name - tool name (one of {@link TOOL_DEFINITIONS})
 * @param args - tool arguments object
 * @returns the tool result
 */
export async function callTool(
  ctx: ToolContext,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const handler = HANDLERS[name];
  if (handler === undefined) return toolError(`Unknown tool: ${name}`);
  try {
    return await handler(ctx, args);
  } catch (error) {
    if (error instanceof RangeError) {
      return toolError("The path is outside the space");
    }
    console.error(`MCP tool ${name} failed`, error);
    return toolError("The storage request failed; try again later");
  }
}
