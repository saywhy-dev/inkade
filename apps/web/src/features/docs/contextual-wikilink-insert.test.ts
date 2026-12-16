import { describe, expect, test } from "bun:test";
import { insertContextualWikilink } from "./contextual-wikilink-insert.ts";

describe("insertContextualWikilink", () => {
  test("in edit mode the link goes through the editor, so the next emit cannot revert it", () => {
    const inserted: string[] = [];
    const result = insertContextualWikilink({
      editing: true,
      editor: {
        insertAtTrigger: (input) => {
          inserted.push(input.text);
          return true;
        },
        flushMarkdown: () => "Body with [[Roadmap]] inline",
      },
      currentMarkdown: "Body with ",
      title: "Roadmap",
    });

    expect(inserted).toEqual(["[[Roadmap]]"]);
    // The saved markdown is what the editor flushed, not the stale draft + appended paragraph.
    expect(result.insertedInEditor).toBe(true);
    expect(result.markdown).toBe("Body with [[Roadmap]] inline");
  });

  test("read mode appends the wikilink paragraph", () => {
    const result = insertContextualWikilink({
      editing: false,
      editor: null,
      currentMarkdown: "Existing body\n",
      title: "Roadmap",
    });

    expect(result.insertedInEditor).toBe(false);
    expect(result.markdown).toBe("Existing body\n\n[[Roadmap]]\n");
  });

  test("falls back to the markdown append when the editor rejects the insert", () => {
    const result = insertContextualWikilink({
      editing: true,
      editor: { flushMarkdown: () => "Flushed body", insertAtTrigger: () => false },
      currentMarkdown: "Stale draft",
      title: "Spec",
    });

    expect(result.insertedInEditor).toBe(false);
    expect(result.markdown).toBe("Flushed body\n\n[[Spec]]\n");
  });
});
