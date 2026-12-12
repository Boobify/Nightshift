import type { ThemeColors, ThemeDefinition } from "../themePalettes.ts";
import { NIGHTSHIFT_THEME_ID } from "./identity.ts";

// Compact dark graphite first. Aqua marks focus and selection; gold stays for the next decision.
const DARK: ThemeColors = {
  canvas: "#14171a",
  chrome: "#14171a",
  toolbar: "#14171a",
  toolbarForeground: "#e6eaee",
  toolbarBorder: "#2a3138",
  toolbarControl: "#1c2126",
  toolbarControlForeground: "#e6eaee",
  toolbarControlHover: "#232930",
  surface: "#1c2126",
  surfaceRaised: "#1c2126",
  surfaceOverlay: "#1c2126",
  text: "#e6eaee",
  textMuted: "#9aa6b2",
  border: "#2a3138",
  input: "#343c44",
  focus: "#4fd1c5",
  accent: "#4fd1c5",
  accentForeground: "#0b1716",
  secondary: "#1c2126",
  secondaryForeground: "#e6eaee",
  muted: "#1c2126",
  mutedForeground: "#9aa6b2",
  placeholder: "#8a96a2",
  secondaryLabel: "#9aa6b2",
  iconMuted: "#9aa6b2",
  error: "#f26b6b",
  errorForeground: "#ff8a8a",
  errorSurface: "#33191b",
  warning: "#f0a04b",
  warningForeground: "#f5b868",
  warningSurface: "#33261a",
  update: "#4fd1c5",
  updateForeground: "#4fd1c5",
  updateSurface: "#16302e",
  accentSurface: "#222930",
  accentSurfaceForeground: "#e6eaee",
  messageSurface: "#222930",
  messageForeground: "#e6eaee",
  messageAction: "#4fd1c5",
  messageActionForeground: "#0b1716",
  messageActionHover: "#6adbd0",
  codeBackground: "#181c20",
  codeForeground: "#e6eaee",
  searchMatchBackground: "#6b5520",
  searchMatchForeground: "#e6eaee",
  searchMatchActiveBackground: "#e3b341",
  searchMatchActiveForeground: "#14171a",
  sidebar: "#111417",
  sidebarForeground: "#e6eaee",
  sidebarMutedForeground: "#9aa6b2",
  sidebarControlSurface: "#1c2126",
  sidebarRowHover: "#1a1f24",
  sidebarRowActive: "#20262c",
  sidebarRowSelected: "#1c2126",
  sidebarBorder: "#222930",
  terminalBackground: "#14171a",
  terminalForeground: "#e6eaee",
  terminalCursor: "#4fd1c5",
  terminalSelection: "#2c4a48",
  terminalScrollbar: "#2a3138",
  terminalScrollbarHover: "#3a434c",
};

const LIGHT: ThemeColors = {
  canvas: "#f7f8fa",
  chrome: "#f7f8fa",
  toolbar: "#f7f8fa",
  toolbarForeground: "#1b2026",
  toolbarBorder: "#dde2e7",
  toolbarControl: "#ffffff",
  toolbarControlForeground: "#1b2026",
  toolbarControlHover: "#eef1f4",
  surface: "#ffffff",
  surfaceRaised: "#ffffff",
  surfaceOverlay: "#ffffff",
  text: "#1b2026",
  textMuted: "#56616c",
  border: "#dde2e7",
  input: "#c9d0d7",
  focus: "#0f766e",
  accent: "#0f766e",
  accentForeground: "#ffffff",
  secondary: "#eef1f4",
  secondaryForeground: "#1b2026",
  muted: "#eef1f4",
  mutedForeground: "#56616c",
  placeholder: "#636e79",
  secondaryLabel: "#56616c",
  iconMuted: "#56616c",
  error: "#d93d3d",
  errorForeground: "#b42323",
  errorSurface: "#fbecec",
  warning: "#c77a12",
  warningForeground: "#8f5300",
  warningSurface: "#fbf1e3",
  update: "#0f766e",
  updateForeground: "#0f766e",
  updateSurface: "#e2f3f1",
  accentSurface: "#eef1f4",
  accentSurfaceForeground: "#1b2026",
  messageSurface: "#eaeef2",
  messageForeground: "#1b2026",
  messageAction: "#0f766e",
  messageActionForeground: "#ffffff",
  messageActionHover: "#0d655e",
  codeBackground: "#ffffff",
  codeForeground: "#1b2026",
  searchMatchBackground: "#f6de9a",
  searchMatchForeground: "#1b2026",
  searchMatchActiveBackground: "#e3b341",
  searchMatchActiveForeground: "#1b2026",
  sidebar: "#f0f2f5",
  sidebarForeground: "#1b2026",
  sidebarMutedForeground: "#56616c",
  sidebarControlSurface: "#e6eaee",
  sidebarRowHover: "#e9ecf0",
  sidebarRowActive: "#ffffff",
  sidebarRowSelected: "#ffffff",
  sidebarBorder: "#dde2e7",
  terminalBackground: "#f7f8fa",
  terminalForeground: "#1b2026",
  terminalCursor: "#0f766e",
  terminalSelection: "#cde8e5",
  terminalScrollbar: "#d3d9df",
  terminalScrollbarHover: "#b8c0c8",
};

/*
 * A calm, macOS-like feel on top of the palette: system type, 13px UI text, rounder corners,
 * hairlines, translucent chrome, segmented controls and a soft focus halo. The web app adopts this
 * sheet only while this theme is applied, so every other theme renders exactly as before.
 * `:root[data-theme-id]` outranks the stock `:root` dark variant, and the sheet orders after it.
 */
const MAC_CSS = String.raw`
:root[data-theme-id] {
  --font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Inter, system-ui, sans-serif;
  --font-mono: ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace;
  --text-sm: 0.8125rem;
  --text-sm--line-height: calc(1.25 / 0.8125);
  /* Chips 6px, inputs 8px, cards and popovers 10px; buttons keep --control-radius (8px). */
  --radius: 10px;
  --glass-blur: 24px;
  --glass-saturation: 1.6;
  --app-scrollbar-thumb: color-mix(in srgb, var(--foreground) 36%, transparent);
  --app-scrollbar-thumb-hover: color-mix(in srgb, var(--foreground) 52%, transparent);
  --ns-segment: var(--card);
  --ns-raised:
    inset 0 0.5px 0 rgb(255 255 255 / 0.1),
    0 0 0 0.5px rgb(0 0 0 / 0.16),
    0 1px 2px rgb(0 0 0 / 0.24);
}
/* Tabular numerals where values line up or tick: tables, times, check values. */
:is(table, time, [data-numeric]) {
  font-variant-numeric: tabular-nums;
}
:root.dark[data-theme-id] {
  --ns-segment: color-mix(in srgb, var(--foreground) 14%, var(--card));
}
/* Hairline separators: 1px at low alpha, so they soften over raised surfaces too. */
:root[data-theme-id]:not([data-theme-id=""]) {
  --border: color-mix(in srgb, var(--app-theme-text) 11%, transparent);
}
:is(h1, h2, h3, [data-slot="empty-title"], [data-slot="dialog-title"]) {
  letter-spacing: -0.01em;
}

/* Floating surfaces get a soft layered shadow; flat content keeps none. */
:is(.dropdown-glass, .dialog-glass):not([data-slot="tooltip-popup"]) {
  box-shadow:
    0 0 0 0.5px rgb(0 0 0 / 0.12),
    0 2px 6px -1px rgb(0 0 0 / 0.08),
    0 16px 36px -12px rgb(0 0 0 / 0.22);
}
:root.dark :is(.dropdown-glass, .dialog-glass):not([data-slot="tooltip-popup"]) {
  box-shadow:
    inset 0 0.5px 0 rgb(255 255 255 / 0.08),
    0 0 0 0.5px rgb(0 0 0 / 0.6),
    0 2px 6px -1px rgb(0 0 0 / 0.3),
    0 18px 40px -12px rgb(0 0 0 / 0.6);
}
@media (min-width: 640px) {
  .dialog-glass {
    border-radius: 12px;
  }
}

/* Translucent chrome. The sidebar holds a scrolling list and the panel strip a window-controls
   region, so neither takes a backdrop blur: over the window background a tint looks the same. */
[data-app-sidebar] [data-slot="sidebar-inner"] {
  background-color: color-mix(in srgb, var(--sidebar) 86%, transparent);
}
[data-right-panel-tabbar] {
  background-color: color-mix(in srgb, var(--toolbar-background) 86%, transparent);
}
@media (prefers-reduced-transparency: reduce) {
  [data-app-sidebar] [data-slot="sidebar-inner"] {
    background-color: var(--sidebar);
  }
  [data-right-panel-tabbar] {
    background-color: var(--toolbar-background);
  }
  .dropdown-glass,
  .dialog-glass {
    background: var(--popover) !important;
    -webkit-backdrop-filter: none;
    backdrop-filter: none;
  }
}

/* Segmented controls: a recessed track with one raised segment. */
:is([data-slot="toggle-group"][data-variant="segmented"], [data-segmented-tabs]) {
  gap: 2px;
  padding: 2px;
  border: 0;
  border-radius: var(--control-radius);
  background-color: color-mix(in srgb, var(--foreground) 7%, transparent);
  box-shadow:
    inset 0 1px 2px rgb(0 0 0 / 0.18),
    inset 0 0 0 0.5px rgb(0 0 0 / 0.14);
}
[data-segmented-tabs] {
  margin: 8px 12px 4px;
}
:is(
    [data-slot="toggle-group"][data-variant="segmented"] > [data-slot="toggle"],
    [data-segmented-tabs] > [role="tab"]
  ) {
  flex: 1 1 0;
  margin: 0;
  border: 0;
  border-radius: calc(var(--control-radius) - 2px);
  padding-block: 3px;
  min-height: 28px;
}
@media (pointer: coarse) {
  :is(
      [data-slot="toggle-group"][data-variant="segmented"] > [data-slot="toggle"],
      [data-segmented-tabs] > [role="tab"]
    ) {
    min-height: 44px;
  }
}
:is(
    [data-slot="toggle-group"][data-variant="segmented"] > [data-slot="toggle"][data-pressed],
    [data-segmented-tabs] > [role="tab"][aria-selected="true"]
  ) {
  background-color: var(--ns-segment);
  color: var(--foreground);
  box-shadow: var(--ns-raised);
}

/*
 * A focus halo wherever a control draws a focus ring: a solid 1px ring (3:1 or more on every
 * surface) inside a 3px soft one, in the ring's own colour so a destructive ring stays red.
 */
:focus-visible {
  --tw-ring-offset-width: 0px;
  --tw-ring-offset-shadow: 0 0 #0000;
  --ns-focus-ring: var(--tw-ring-color, var(--ring));
  --tw-ring-shadow:
    var(--tw-ring-inset,) 0 0 0 1px var(--ns-focus-ring),
    var(--tw-ring-inset,) 0 0 0 3px color-mix(in srgb, var(--ns-focus-ring) 40%, transparent);
}
/* The selected segment's raised shadow would otherwise replace its focus ring. */
:is(
    [data-slot="toggle-group"][data-variant="segmented"] > [data-slot="toggle"][data-pressed],
    [data-segmented-tabs] > [role="tab"][aria-selected="true"]
  ):focus-visible {
  box-shadow:
    inset 0 0 0 1px var(--ring),
    0 0 0 3px color-mix(in srgb, var(--ring) 40%, transparent),
    var(--ns-raised);
}


/* Short ease-out feedback for hover, press and segment changes only. */
:is([data-slot="button"], [data-slot="toggle"], [data-segmented-tabs] > [role="tab"]) {
  transition-property: color, background-color, border-color, box-shadow, scale;
  transition-duration: 150ms;
  transition-timing-function: ease-out;
}
@media (prefers-reduced-motion: reduce) {
  :is([data-slot="button"], [data-slot="toggle"], [data-segmented-tabs] > [role="tab"]) {
    transition: none;
  }
}
`;

export const NIGHTSHIFT_THEME: ThemeDefinition = {
  id: NIGHTSHIFT_THEME_ID,
  label: "Nightshift",
  appearance: "dark",
  colors: DARK,
  variants: { light: LIGHT },
  css: MAC_CSS,
};
