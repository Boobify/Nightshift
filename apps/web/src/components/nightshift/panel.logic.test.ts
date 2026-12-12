import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { appendDraftText, keepNewest, setBounded, subscriptionInput } from "./panel.logic";

describe("keepNewest", () => {
  it("trims an oversized stored list to its newest entries and leaves a small one alone", () => {
    const stored = Array.from({ length: 250 }, (_, index) => index);
    const kept = keepNewest(stored, 200);
    expect(kept).toHaveLength(200);
    expect(kept[0]).toBe(50);
    expect(kept.at(-1)).toBe(249);
    expect(keepNewest([1, 2, 3], 200)).toEqual([1, 2, 3]);
    expect(keepNewest([1, 2, 3], 0)).toEqual([]);
  });
});

describe("subscriptionInput", () => {
  const projectId = ProjectId.make("project");

  it("subscribes only to a project while the panel is visible", () => {
    expect(subscriptionInput(true, projectId)).toEqual({ projectId });
    expect(subscriptionInput(false, projectId)).toBeNull();
    expect(subscriptionInput(true, null)).toBeNull();
  });
});

describe("setBounded", () => {
  it("moves an updated key to the newest end and drops the least recently updated", () => {
    const start = { a: 1, b: 2, c: 3 };
    expect(Object.keys(setBounded(start, "a", 9, 3))).toEqual(["b", "c", "a"]);
    expect(setBounded(start, "d", 4, 3)).toEqual({ b: 2, c: 3, d: 4 });
  });
});

describe("appendDraftText", () => {
  it("adds after what the user typed, and becomes the draft when it is empty", () => {
    expect(appendDraftText("my notes\n", "request")).toBe("my notes\n\nrequest");
    expect(appendDraftText("  \n", "request")).toBe("request");
  });
});
