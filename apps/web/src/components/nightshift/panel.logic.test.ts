import { ProjectId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { appendDraftText, setBounded, subscriptionInput } from "./panel.logic";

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
