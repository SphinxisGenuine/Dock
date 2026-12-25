import { describe, expect, it } from "vitest";
import {
  QUICK_NOTE_SAVE_DEBOUNCE_MS,
  QUICK_NOTE_STORAGE_KEY,
  buildQuickNoteStoragePayload,
  formatCharacterCount,
  hasQuickNoteContent,
  parseQuickNoteStoragePayload,
  pickNewerQuickNoteDraft,
} from "../src/components/QuickNoteWindow";

describe("QuickNote helpers", () => {
  it("formats character counts with singular and plural grammar", () => {
    expect(formatCharacterCount("")).toBe("0 characters");
    expect(formatCharacterCount("a")).toBe("1 character");
    expect(formatCharacterCount("ab")).toBe("2 characters");
    expect(formatCharacterCount("a".repeat(42))).toBe("42 characters");
    expect(formatCharacterCount("   ")).toBe("3 characters");
  });

  it("detects non-empty title or content while ignoring whitespace-only strings", () => {
    expect(hasQuickNoteContent("", "")).toBe(false);
    expect(hasQuickNoteContent("   ", "\n\t  ")).toBe(false);
    expect(hasQuickNoteContent("Meeting", "")).toBe(true);
    expect(hasQuickNoteContent("", "Buy coffee")).toBe(true);
    expect(hasQuickNoteContent("  Idea ", "  Details  ")).toBe(true);
  });

  it("builds valid QuickNoteDraft storage payloads", () => {
    const fixed = buildQuickNoteStoragePayload("Title", "Body", "2026-01-01T00:00:00.000Z");
    expect(fixed).toEqual({
      title: "Title",
      content: "Body",
      updatedAt: "2026-01-01T00:00:00.000Z",
    });

    const auto = buildQuickNoteStoragePayload("T", "C");
    expect(auto.title).toBe("T");
    expect(auto.content).toBe("C");
    expect(Number.isNaN(Date.parse(auto.updatedAt))).toBe(false);
  });

  it("parses valid and rejects malformed localStorage payloads", () => {
    expect(parseQuickNoteStoragePayload(null)).toBeNull();
    expect(parseQuickNoteStoragePayload("")).toBeNull();
    expect(parseQuickNoteStoragePayload("{not-json")).toBeNull();
    expect(parseQuickNoteStoragePayload(JSON.stringify({ title: 123, content: "x" }))).toBeNull();
    expect(parseQuickNoteStoragePayload(JSON.stringify({ title: "a" }))).toBeNull();

    expect(
      parseQuickNoteStoragePayload(
        JSON.stringify({ title: "Note", content: "Hello", updatedAt: "2026-02-01T10:00:00.000Z" })
      )
    ).toEqual({
      title: "Note",
      content: "Hello",
      updatedAt: "2026-02-01T10:00:00.000Z",
    });

    expect(
      parseQuickNoteStoragePayload(JSON.stringify({ title: "Note", content: "Hello" }))
    ).toEqual({
      title: "Note",
      content: "Hello",
      updatedAt: "",
    });
  });

  it("picks the newer or non-empty draft during local/remote sync", () => {
    expect(pickNewerQuickNoteDraft(null, null)).toEqual({
      title: "",
      content: "",
      updatedAt: "",
    });

    const remoteOnly = buildQuickNoteStoragePayload("Remote", "From server", "2026-02-01T10:00:00.000Z");
    expect(pickNewerQuickNoteDraft(null, remoteOnly)).toEqual(remoteOnly);

    const localOnly = buildQuickNoteStoragePayload("Local", "Offline note", "2026-02-01T09:00:00.000Z");
    expect(pickNewerQuickNoteDraft(localOnly, null)).toEqual(localOnly);

    // Non-empty draft beats empty draft even if empty has a newer timestamp
    const emptyNewer = buildQuickNoteStoragePayload("", "", "2026-02-01T12:00:00.000Z");
    expect(pickNewerQuickNoteDraft(localOnly, emptyNewer)).toEqual(localOnly);
    expect(pickNewerQuickNoteDraft(emptyNewer, remoteOnly)).toEqual(remoteOnly);

    // When both are non-empty, newer timestamp wins
    const localNewer = buildQuickNoteStoragePayload("Local New", "Updated", "2026-02-01T11:00:00.000Z");
    expect(pickNewerQuickNoteDraft(localNewer, remoteOnly)).toEqual(localNewer);
    expect(pickNewerQuickNoteDraft(localOnly, remoteOnly)).toEqual(remoteOnly);
  });

  it("exposes expected persistence constants", () => {
    expect(QUICK_NOTE_STORAGE_KEY).toBe("parking.quickNoteDraft");
    expect(QUICK_NOTE_SAVE_DEBOUNCE_MS).toBe(200);
  });
});
