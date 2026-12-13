import { describe, expect, it } from "vite-plus/test";

import { nameHasWords, nameWords } from "./studioNames.ts";

describe("nameWords", () => {
  it("splits on separators, camelCase and digits", () => {
    expect(nameWords("VanBay_Tickets")).toEqual(["van", "bay", "tickets"]);
    expect(nameWords("Savanna")).toEqual(["savanna"]);
    expect(nameWords("01  •  Routes.Staff door")).toEqual(["01", "routes", "staff", "door"]);
    expect(nameWords("HTTPServer")).toEqual(["http", "server"]);
    expect(nameWords("Jewel2")).toEqual(["jewel", "2"]);
    expect(nameWords("•  ")).toEqual([]);
  });
});

describe("nameHasWords", () => {
  it("matches whole words, ignoring case", () => {
    expect(nameHasWords("VanBay", "van")).toBe(true);
    expect(nameHasWords("Van", "van")).toBe(true);
    expect(nameHasWords("Savanna   •   acacia walk", "van")).toBe(false);
    expect(nameHasWords("Vent03", "vent")).toBe(true);
    expect(nameHasWords("Advent", "vent")).toBe(false);
    expect(nameHasWords("Staff door", "door")).toBe(true);
    expect(nameHasWords("Doors", "door")).toBe(false);
  });
  it("matches a phrase of several words in order", () => {
    expect(nameHasWords("Staff door", "staff door")).toBe(true);
    expect(nameHasWords("StaffDoor", "staff door")).toBe(true);
    expect(nameHasWords("Door staff", "staff door")).toBe(false);
    expect(nameHasWords("anything", "  ")).toBe(false);
  });
});
