import "../../index.css";

import { describe, expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { readAppliedThemeCss } from "../../themeCss";
import { applyThemePalette } from "../../themePalette";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

function probe(screen: Awaited<ReturnType<typeof render>>) {
  const text = getComputedStyle(screen.getByText("Body text").element());
  const track = getComputedStyle(screen.getByRole("group").element());
  const pressed = getComputedStyle(screen.getByRole("button", { name: "One" }).element());
  return {
    sheet: readAppliedThemeCss(),
    font: text.fontFamily,
    size: text.fontSize,
    numerals: text.fontVariantNumeric,
    trackRadius: track.borderTopLeftRadius,
    trackShadow: track.boxShadow,
    pressedShadow: pressed.boxShadow,
  };
}

describe("Nightshift theme styles", () => {
  it("apply only while the Nightshift theme is on and leave nothing behind for another theme", async () => {
    document.documentElement.classList.add("dark");
    await using screen = await render(
      <div>
        <p className="text-sm">Body text</p>
        <ToggleGroup aria-label="Choice" value={["one"]}>
          <Toggle value="one">One</Toggle>
          <Toggle value="two">Two</Toggle>
        </ToggleGroup>
      </div>,
    );

    applyThemePalette("ocean", "dark");
    const before = probe(screen);
    expect(before.sheet).toBe("");
    expect(before.size).toBe("14px");

    applyThemePalette("nightshift", "dark");
    const mac = probe(screen);
    expect(mac.sheet).toContain("--radius: 10px");
    expect(mac.size).toBe("13px");
    expect(mac.font).toMatch(/^-apple-system, BlinkMacSystemFont, "SF Pro Text"/);
    expect(mac.numerals).toBe("tabular-nums");
    expect(mac.trackRadius).toBe("8px");
    expect(mac.trackShadow).toContain("inset");
    expect(mac.pressedShadow).not.toBe(before.pressedShadow);

    applyThemePalette("ocean", "dark");
    expect(probe(screen)).toEqual(before);
  });
});
