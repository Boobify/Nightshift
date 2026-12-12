import { describe, expect, it } from "vite-plus/test";

import { assertNotOfficialHome } from "./identity.ts";

const refusal = (path: string) =>
  `Nightshift refuses to use the T3 Code data directory (${path}). Set NIGHTSHIFT_HOME to a different folder.`;

describe("assertNotOfficialHome", () => {
  it.each([
    ["C:\\Users\\Owner\\.t3", "C:\\Users\\Owner"],
    ["c:/users/owner/.T3/", "C:\\Users\\Owner"],
    ["C:\\Users\\Owner\\work\\..\\.t3\\.", "C:\\Users\\Owner\\"],
    ["/home/owner//.t3", "/home/owner"],
    ["C:\\Users\\Owner\\.t3.", "C:\\Users\\Owner"],
    ["C:\\Users\\Owner\\.t3 . ", "C:\\Users\\Owner"],
    ["C:\\Users\\Owner.\\.t3", "C:\\Users\\Owner"],
  ])("refuses %s for the home %s", (resolvedHome, userHomeDir) => {
    expect(() => assertNotOfficialHome(resolvedHome, userHomeDir)).toThrow(refusal(resolvedHome));
  });

  it.each([
    ["C:\\Users\\Owner\\.nightshift", "C:\\Users\\Owner"],
    ["C:\\Users\\Owner\\.t3\\scratch\\Nightshift\\.t3", "C:\\Users\\Owner"],
    ["C:\\Users\\Owner\\.t3\\dev", "C:\\Users\\Owner"],
    ["C:\\Users\\Other\\.t3", "C:\\Users\\Owner"],
    ["/home/owner/.t3-old", "/home/owner"],
    ["C:\\Users\\Owner\\.t3.x", "C:\\Users\\Owner"],
  ])("allows %s for the home %s", (resolvedHome, userHomeDir) => {
    expect(() => assertNotOfficialHome(resolvedHome, userHomeDir)).not.toThrow();
  });
});
