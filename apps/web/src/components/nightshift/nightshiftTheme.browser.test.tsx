import "../../index.css";

import { describe, expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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
        <p data-numeric className="text-sm">
          Body text
        </p>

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

// The Nightshift focus colour, dark: #4fd1c5.
const AQUA = "rgb(79, 209, 197)";
const ring = "outline-none focus-visible:ring-2 focus-visible:ring-inset";

describe("Nightshift focus and segments", () => {
  it("keeps a solid focus ring on the selected tab and segment, and a destructive ring red", async () => {
    document.documentElement.classList.add("dark");
    applyThemePalette("nightshift", "dark");
    await using screen = await render(
      <div>
        <div role="tablist" aria-label="Views" data-segmented-tabs>
          <button
            type="button"
            role="tab"
            aria-selected
            className={`${ring} focus-visible:ring-ring`}
          >
            Today
          </button>
          <button type="button" role="tab" aria-selected={false} tabIndex={-1}>
            Map
          </button>
        </div>
        <ToggleGroup aria-label="Focus" value={["one"]}>
          <Toggle value="one">One</Toggle>
        </ToggleGroup>
        <button type="button" className={`${ring} focus-visible:ring-destructive`}>
          Delete
        </button>
      </div>,
    );
    const shadow = (name: string, role: "tab" | "button") =>
      getComputedStyle(screen.getByRole(role, { name }).element()).boxShadow;

    await userEvent.tab();
    await expect.element(screen.getByRole("tab", { name: "Today" })).toHaveFocus();
    expect(shadow("Today", "tab")).toContain(AQUA);
    expect(
      Number.parseFloat(
        getComputedStyle(screen.getByRole("tab", { name: "Today" }).element()).height,
      ),
    ).toBeGreaterThanOrEqual(28);

    await userEvent.tab();
    await expect.element(screen.getByRole("button", { name: "One" })).toHaveFocus();
    expect(shadow("One", "button")).toContain(AQUA);

    await userEvent.tab();
    const destructive = shadow("Delete", "button");
    expect(destructive).not.toContain(AQUA);
    expect(destructive).not.toBe("none");
  });
});
