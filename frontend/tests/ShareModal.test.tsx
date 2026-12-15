/**
 * Frontend tests for the file share modal: a Gambol native dialog that
 * generates a short link, shows it in a readonly input group with an
 * attached copy button, and reports the copied state on that button.
 *
 * Author: John Grimes
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { ShareModal } from "../src/components/ShareModal";
import type { ShareModalProps } from "../src/components/ShareModal";
import type { FileEntry } from "../src/api/client";

/** The file being shared. */
const file: FileEntry = {
  key: "users/alice/data.csv",
  name: "data.csv",
  size: 12,
  lastModified: "2026-08-12T00:00:00.000Z",
};

/** The short link the stubbed API returns. */
const LINK = "http://localhost:5173/s/AbCdEf123456";

/** Clipboard stub installed on navigator for each test. */
let writeText: Mock<(text: string) => Promise<void>>;

/**
 * Stub the share-url endpoint. `pending` keeps the request in flight.
 *
 * @param pending - never settle the request
 */
function stubShareUrl(pending = false): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url !== "/api/files/share-url" || init?.method !== "POST") {
        return Promise.reject(new Error(`Unhandled request: ${url}`));
      }
      if (pending) return new Promise<Response>(() => {});
      return Promise.resolve(
        new Response(
          JSON.stringify({ url: LINK, expiresAt: "2026-08-19T00:00:00.000Z" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    }),
  );
}

/** Drain the fetch promise chain, which `act` does not wait for. */
async function flush(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

/**
 * Render the ShareModal into jsdom.
 *
 * @param props - prop overrides
 * @returns the container holding the modal
 */
async function renderModal(
  props: Partial<ShareModalProps> = {},
): Promise<HTMLElement> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(<ShareModal file={file} onClose={() => {}} {...props} />);
  });
  await flush();
  return container;
}

/**
 * Find a button by its trimmed text or accessible name.
 *
 * @param scope - element to search in
 * @param name - text or aria-label
 * @returns the button, or undefined
 */
function button(
  scope: ParentNode,
  name: string,
): HTMLButtonElement | undefined {
  return Array.from(scope.querySelectorAll("button")).find(
    (candidate) =>
      candidate.getAttribute("aria-label") === name ||
      candidate.textContent?.trim() === name,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  writeText = vi.fn<(text: string) => Promise<void>>(() => Promise.resolve());
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("ShareModal", () => {
  it("opens as a native modal dialog named by its title", async () => {
    stubShareUrl();
    const container = await renderModal();

    const dialog = container.querySelector("dialog.gambol-dialog");
    expect(dialog?.hasAttribute("open")).toBe(true);
    const titleId = dialog?.getAttribute("aria-labelledby") ?? "";
    expect(document.getElementById(titleId)?.textContent).toBe(
      "Share data.csv",
    );
    // Done is the dialog's one primary action.
    const primaries = dialog?.querySelectorAll(".gambol-btn-primary");
    expect(primaries?.length).toBe(1);
    expect(primaries?.[0]?.textContent?.trim()).toBe("Done");
  });

  it("shows Generating link… while the link is requested", async () => {
    stubShareUrl(true);
    const container = await renderModal();

    const status = Array.from(
      container.querySelectorAll('[role="status"]'),
    ).find((element) => element.textContent?.includes("Generating link…"));
    expect(status).toBeDefined();
  });

  it("puts the link in a readonly input group with an attached copy button", async () => {
    stubShareUrl();
    const container = await renderModal();

    const input = container.querySelector("#share-link") as HTMLInputElement;
    expect(input.value).toBe(LINK);
    expect(input.readOnly).toBe(true);
    const group = input.closest(".gambol-input-group");
    expect(group).not.toBeNull();
    expect(button(group as Element, "Copy link")).toBeDefined();
  });

  it("marks the copy button copied, then reverts it after two seconds", async () => {
    stubShareUrl();
    const container = await renderModal();

    await act(async () => {
      button(container, "Copy link")?.click();
    });
    await flush();

    expect(writeText).toHaveBeenCalledWith(LINK);
    const copied = button(container, "Copied");
    expect(copied?.getAttribute("data-state")).toBe("copied");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    const reverted = button(container, "Copy link");
    expect(reverted).toBeDefined();
    expect(reverted?.hasAttribute("data-state")).toBe(false);
  });

  it("shows a clipboard failure as a danger alert", async () => {
    stubShareUrl();
    writeText.mockImplementation(() => Promise.reject(new Error("denied")));
    const container = await renderModal();

    await act(async () => {
      button(container, "Copy link")?.click();
    });
    await flush();

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.classList.contains("gambol-alert-danger")).toBe(true);
    expect(alert?.textContent).toContain("Could not copy the link");
  });

  it("closes on Escape (the native cancel event)", async () => {
    stubShareUrl();
    const onClose = vi.fn();
    const container = await renderModal({ onClose });

    await act(async () => {
      container
        .querySelector("dialog")
        ?.dispatchEvent(new Event("cancel", { cancelable: true }));
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
