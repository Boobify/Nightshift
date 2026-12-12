import { describe, expect, it } from "vite-plus/test";

import { getThemeColorsForAppearance, type ThemeColorRole } from "../themePalettes.ts";
import { NIGHTSHIFT_THEME } from "./theme.ts";

const luminance = (hex: string) => {
  const channels = [1, 3, 5].map((start) => {
    const value = Number.parseInt(hex.slice(start, start + 2), 16) / 255;
    return value <= 0.039_28 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
};

const contrast = (a: string, b: string) => {
  const [light, dark] = [luminance(a), luminance(b)].toSorted((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
};

const TEXT_PAIRS: ReadonlyArray<readonly [ThemeColorRole, ThemeColorRole]> = [
  ["text", "canvas"],
  ["text", "surface"],
  ["textMuted", "canvas"],
  ["textMuted", "surface"],
  ["mutedForeground", "muted"],
  ["placeholder", "surface"],
  ["sidebarForeground", "sidebar"],
  ["sidebarMutedForeground", "sidebar"],
  ["toolbarForeground", "toolbar"],
  ["accentForeground", "accent"],
  ["messageForeground", "messageSurface"],
  ["messageActionForeground", "messageAction"],
  ["codeForeground", "codeBackground"],
  ["terminalForeground", "terminalBackground"],
];

describe("Nightshift theme", () => {
  it.each(["dark", "light"] as const)("keeps text at 4.5:1 or more in %s", (appearance) => {
    const colors = getThemeColorsForAppearance(NIGHTSHIFT_THEME, appearance)!;
    for (const [text, surface] of TEXT_PAIRS) {
      expect(
        contrast(colors[text], colors[surface]),
        `${text} on ${surface}`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});
