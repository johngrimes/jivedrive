import { expect, test } from "@playwright/test";
import type { APIRequestContext, TestInfo } from "@playwright/test";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { STUB_ISSUER, expectSignedInAs, signInWithProvider } from "./helpers";

/** The MCP resource URL of the e2e server. */
const RESOURCE = "http://localhost:5173/mcp";

/** The pre-registered MCP client at the stub provider (e2eServer.ts). */
const MCP_CLIENT = {
  id: "hermes",
  secret: "e2e-hermes-secret",
  redirectUri: "http://127.0.0.1:27901/callback",
};

/** The result of one MCP `tools/call`. */
interface ToolResult {
  isError?: boolean;
  content: { type: string; text?: string }[];
  structuredContent?: Record<string, unknown>;
}

/** The JSON-RPC response fields these tests read. */
interface McpResponse {
  result?: {
    serverInfo?: {
      name: string;
      icons?: { src: string; mimeType: string; sizes: string[] }[];
    };
    tools?: { name: string }[];
  } & Partial<ToolResult>;
  error?: { code: number; message: string };
}

/**
 * Call one MCP JSON-RPC method with a bearer token.
 *
 * @param request - API request context
 * @param token - the access token
 * @param method - JSON-RPC method
 * @param params - JSON-RPC params
 * @param protocolVersion - the `MCP-Protocol-Version` header to send
 * @returns the HTTP status, headers and parsed body (null for no body)
 */
async function mcp(
  request: APIRequestContext,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  protocolVersion = "2025-06-18",
): Promise<{
  status: number;
  headers: Record<string, string>;
  body: McpResponse | null;
}> {
  const res = await request.post("/mcp", {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": protocolVersion,
    },
    data: { jsonrpc: "2.0", id: 1, method, params },
  });
  const text = await res.text();
  // The server under test produced this JSON; the assertions below check
  // the fields they read.
  const body: McpResponse | null = text ? JSON.parse(text) : null;
  return { status: res.status(), headers: res.headers(), body };
}

/**
 * Call one MCP tool and return its result object.
 *
 * @param request - API request context
 * @param token - the access token
 * @param name - tool name
 * @param args - tool arguments
 * @returns the tools/call result
 */
async function callTool(
  request: APIRequestContext,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const { status, body } = await mcp(request, token, "tools/call", {
    name,
    arguments: args,
  });
  expect(status).toBe(200);
  expect(body?.result?.content).toBeDefined();
  return {
    isError: body?.result?.isError,
    content: body?.result?.content ?? [],
    structuredContent: body?.result?.structuredContent,
  };
}

/**
 * Mint an access token at the stub provider's test endpoint, shaped like
 * Signet's (audience = the MCP resource).
 *
 * @param request - API request context
 * @param sub - the subject
 * @param scope - the granted scopes
 * @returns the access token
 */
async function mintToken(
  request: APIRequestContext,
  sub: string,
  scope = "drive",
): Promise<string> {
  const res = await request.post(`${STUB_ISSUER}/test/access-token`, {
    data: { sub, scope },
  });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { access_token: string }).access_token;
}

/**
 * A file name unique to this test attempt (retries share one server).
 *
 * @param base - readable base name
 * @param testInfo - the running test
 * @returns the unique name
 */
function attemptName(base: string, testInfo: TestInfo): string {
  return `${base}-r${testInfo.retry}`;
}

test("an unauthenticated MCP call points the client at Signet", async ({
  request,
}) => {
  const res = await request.post("/mcp", {
    data: { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
  });
  expect(res.status()).toBe(401);
  expect(res.headers()["www-authenticate"]).toBe(
    'Bearer resource_metadata="http://localhost:5173/.well-known/oauth-protected-resource/mcp"',
  );

  for (const path of [
    "/.well-known/oauth-protected-resource/mcp",
    "/.well-known/oauth-protected-resource",
  ]) {
    const resource = await request.get(path);
    expect(await resource.json()).toEqual({
      resource: RESOURCE,
      authorization_servers: [STUB_ISSUER],
      scopes_supported: ["drive"],
      bearer_methods_supported: ["header"],
      resource_name: "JiveDrive",
    });
  }
  // JiveDrive is no longer an authorization server.
  const server = await request.get("/.well-known/oauth-authorization-server");
  expect(server.status()).toBe(404);
});

test("an MCP client gets a token from the provider and uses the drive", async ({
  page,
  request,
}, testInfo) => {
  // The MCP client's authorization code flow with PKCE, as Hermes runs
  // it: the user signs in at the provider in the browser, the provider
  // redirects to the client's loopback callback server, and the client
  // exchanges the code with its secret.
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const loopback = createServer((_req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("done");
  });
  await new Promise<void>((resolve) =>
    loopback.listen(27901, "127.0.0.1", resolve),
  );
  let callback: URL;
  try {
    const authorize = new URL(`${STUB_ISSUER}/authorize`);
    for (const [name, value] of Object.entries({
      response_type: "code",
      client_id: MCP_CLIENT.id,
      redirect_uri: MCP_CLIENT.redirectUri,
      scope: "drive",
      state: "mcp-state",
      code_challenge: challenge,
      code_challenge_method: "S256",
      resource: RESOURCE,
    })) {
      authorize.searchParams.set(name, value);
    }
    await page.goto(authorize.toString());
    // mia is seeded linked to the subject stub-mia.
    await page.getByLabel("Username").fill("mia");
    await page.getByRole("button", { name: "Continue" }).click();
    await page.waitForURL(/^http:\/\/127\.0\.0\.1:27901\/callback/);
    callback = new URL(page.url());
  } finally {
    loopback.close();
  }
  expect(callback.searchParams.get("state")).toBe("mcp-state");
  const code = callback.searchParams.get("code") ?? "";

  const tokenRes = await request.post(`${STUB_ISSUER}/token`, {
    headers: {
      Authorization: `Basic ${Buffer.from(`${MCP_CLIENT.id}:${MCP_CLIENT.secret}`).toString("base64")}`,
    },
    form: {
      grant_type: "authorization_code",
      code,
      redirect_uri: MCP_CLIENT.redirectUri,
      code_verifier: verifier,
    },
  });
  expect(tokenRes.status()).toBe(200);
  const token = ((await tokenRes.json()) as { access_token: string })
    .access_token;

  // A client newer than the server (Hermes) sends its own version in both
  // the header and the body; the server answers with one it speaks.
  const init = await mcp(
    request,
    token,
    "initialize",
    {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "e2e", version: "1" },
    },
    "2025-11-25",
  );
  expect(init.status).toBe(200);
  expect(init.body).toMatchObject({
    result: {
      protocolVersion: "2025-06-18",
      serverInfo: { name: "jivedrive" },
    },
  });
  // The advertised icons are served, unauthenticated, from the app origin.
  const icons = init.body?.result?.serverInfo?.icons ?? [];
  expect(icons.map((icon) => icon.src)).toEqual([
    "http://localhost:5173/icon-512.png",
    "http://localhost:5173/icon-192.png",
    "http://localhost:5173/favicon.svg",
  ]);

  const list = await mcp(request, token, "tools/list");
  const names = (list.body?.result?.tools ?? []).map((t) => t.name);
  expect(names.sort()).toEqual([
    "create_folder",
    "create_share_link",
    "get_download_url",
    "get_upload_url",
    "list_folder",
    "list_spaces",
    "move_file",
    "read_file",
    "search",
    "write_file",
  ]);

  const folder = await callTool(request, token, "list_folder", {
    path: "notes",
  });
  expect(folder.isError).toBeFalsy();
  expect(JSON.stringify(folder.structuredContent)).toContain("hello.txt");

  const read = await callTool(request, token, "read_file", {
    path: "notes/hello.txt",
  });
  expect(read.content[0]?.text).toContain("hello from mia");

  const written = `notes/${attemptName("from-claude", testInfo)}.txt`;
  const write = await callTool(request, token, "write_file", {
    path: written,
    content: "written by the assistant",
  });
  expect(write.isError).toBeFalsy();

  // A file too large for the conversation goes straight to storage: the
  // assistant PUTs it to the upload URL with the signed headers, then
  // fetches it back from a download URL.
  const big = `notes/${attemptName("big", testInfo)}.bin`;
  const upload = await callTool(request, token, "get_upload_url", {
    path: big,
  });
  expect(upload.isError).toBeFalsy();
  const { url: putUrl, headers } = upload.structuredContent as {
    url: string;
    headers: Record<string, string>;
  };
  const payload = randomBytes(256 * 1024);
  const put = await request.put(putUrl, { headers, data: payload });
  expect(put.status()).toBe(200);
  // The URL only creates: a second PUT cannot replace the uploaded file.
  const again = await request.put(putUrl, { headers, data: "replaced" });
  expect(again.status()).toBe(412);
  const download = await callTool(request, token, "get_download_url", {
    path: big,
  });
  expect(download.structuredContent?.size).toBe(payload.length);
  const fetched = await request.get(
    (download.structuredContent as { url: string }).url,
  );
  expect(fetched.headers()["content-type"]).toBe("application/octet-stream");
  expect(Buffer.from(await fetched.body()).equals(payload)).toBe(true);

  // A share link created by the assistant opens anonymously and serves
  // the file's bytes from the app's own origin.
  const link = await callTool(request, token, "create_share_link", {
    path: "notes/hello.txt",
    expiresIn: "1h",
  });
  expect(link.isError).toBeFalsy();
  const url = (link.structuredContent as { url: string }).url;
  expect(url).toMatch(/^http:\/\/localhost:5173\/s\/[A-Za-z0-9]{12}$/);
  const opened = await request.get(url);
  expect(await opened.text()).toContain("hello from mia");

  // The written file is visible in mia's web listing.
  await page.context().addCookies([
    {
      name: "jivedrive_session",
      value: "mcp-session",
      url: "http://localhost:5173",
    },
  ]);
  await page.goto("/files?prefix=notes%2F");
  await expectSignedInAs(page, "mia");
  await expect(
    page.getByText(`${attemptName("from-claude", testInfo)}.txt`),
  ).toBeVisible();
});

test("a token without the drive scope is refused with 403", async ({
  request,
}) => {
  const token = await mintToken(request, "stub-mia", "openid profile");
  const res = await mcp(request, token, "tools/list");
  expect(res.status).toBe(403);
  expect(res.headers["www-authenticate"]).toContain(
    'error="insufficient_scope"',
  );
});

test("a forged token is refused with 401 invalid_token", async ({
  request,
}) => {
  const token = await mintToken(request, "stub-mia");
  const [header, payload] = token.split(".");
  const res = await mcp(request, `${header}.${payload}.AAAA`, "tools/list");
  expect(res.status).toBe(401);
  expect(res.headers["www-authenticate"]).toContain('error="invalid_token"');
});

test("a token for a user who has not signed in yet works once they sign in to the web app", async ({
  page,
  request,
}) => {
  // theo is seeded without a link. A retry finds him linked already, in
  // which case the first call simply succeeds.
  const token = await mintToken(request, "stub-theo");
  const first = await mcp(request, token, "tools/list");
  if (first.status === 403) {
    expect(JSON.stringify(first.body)).toContain(
      "Sign in to the JiveDrive web app once first",
    );
    await signInWithProvider(page, "theo");
    await expect(page).toHaveURL(/\/files/);
  }
  const after = await mcp(request, token, "tools/list");
  expect(after.status).toBe(200);
});
