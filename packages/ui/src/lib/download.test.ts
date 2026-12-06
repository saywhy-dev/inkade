import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { saveBlob } from "./download.ts";

describe("saveBlob", () => {
  const originalDocumentDescriptor = Object.getOwnPropertyDescriptor(globalThis, "document");
  const spies: Array<{ mockRestore(): void }> = [];

  afterEach(() => {
    while (spies.length > 0) {
      spies.pop()?.mockRestore();
    }
    if (originalDocumentDescriptor) {
      Object.defineProperty(globalThis, "document", originalDocumentDescriptor);
    } else {
      // @ts-expect-error test cleanup restores absent DOM global
      delete globalThis.document;
    }
  });

  it("clicks a temporary download anchor and defers revokeObjectURL until scheduled timer callback", () => {
    const events: string[] = [];
    const scheduledCallbacks: Array<{ fn: () => void; delay: number | undefined }> = [];
    let clickedAnchor: {
      href: string;
      download: string;
      style: { display: string };
      clicked: boolean;
      removed: boolean;
    } | null = null;

    const fakeAnchor = {
      href: "",
      download: "",
      style: { display: "" },
      clicked: false,
      removed: false,
      click() {
        this.clicked = true;
        events.push("click");
      },
      remove() {
        this.removed = true;
        events.push("remove");
      },
    };

    const appended: unknown[] = [];
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: {
        createElement(tag: string) {
          expect(tag).toBe("a");
          clickedAnchor = fakeAnchor;
          return fakeAnchor as unknown as HTMLAnchorElement;
        },
        body: {
          append(node: unknown) {
            appended.push(node);
            events.push("append");
          },
        } as unknown as HTMLElement,
      },
    });

    spies.push(
      spyOn(URL, "createObjectURL").mockImplementation(() => {
        events.push("create");
        return "blob:inkade-test-1";
      }),
      spyOn(URL, "revokeObjectURL").mockImplementation((url: string) => {
        events.push(`revoke:${url}`);
      }),
      spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, delay?: number) => {
        scheduledCallbacks.push({ fn, delay });
        return 1 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout),
    );

    const blob = new Blob(["hello"], { type: "text/plain" });
    saveBlob(blob, "note.txt");

    expect(appended).toEqual([fakeAnchor]);
    expect(clickedAnchor).not.toBeNull();
    expect(fakeAnchor.href).toBe("blob:inkade-test-1");
    expect(fakeAnchor.download).toBe("note.txt");
    expect(fakeAnchor.clicked).toBe(true);
    expect(fakeAnchor.removed).toBe(true);
    // Must not revoke synchronously before the browser starts reading the blob URL.
    expect(events).toEqual(["create", "append", "click", "remove"]);
    expect(scheduledCallbacks).toHaveLength(1);
    expect(scheduledCallbacks[0]?.delay).toBe(0);

    scheduledCallbacks[0]!.fn();
    expect(events).toEqual(["create", "append", "click", "remove", "revoke:blob:inkade-test-1"]);
  });

  it("no-ops safely when document is unavailable", () => {
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      writable: true,
      value: undefined,
    });
    let created = false;
    spies.push(
      spyOn(URL, "createObjectURL").mockImplementation(() => {
        created = true;
        return "blob:should-not-create";
      }),
    );

    saveBlob(new Blob(["ssr"]), "ssr.txt");
    expect(created).toBe(false);
  });
});
