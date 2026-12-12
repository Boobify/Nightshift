import { msg } from "gt-react";

import { m } from "../../i18n/messages";

const MAX_EDGE = 2000;
// The plan draws with theme classes, which an SVG loaded as an image cannot see.
const INLINED = [
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-dasharray",
  "stroke-opacity",
  "stroke-linecap",
  "stroke-linejoin",
  "paint-order",
  "opacity",
  "font-family",
  "font-size",
  "font-weight",
  "text-anchor",
  "dominant-baseline",
  "visibility",
  "display",
];

/** The rendered plan as a PNG at twice its displayed size, at most 2000 px on the long edge. */
export async function rasterisePlan(svg: SVGSVGElement): Promise<File> {
  const view = svg.ownerDocument.defaultView;
  if (!view) throw new Error(m(msg("The plan is not on screen.")));
  const clone = svg.cloneNode(true) as SVGSVGElement;
  const sources = [svg, ...svg.querySelectorAll("*")];
  const targets = [clone, ...clone.querySelectorAll("*")];
  sources.forEach((source, index) => {
    const computed = view.getComputedStyle(source);
    const target = targets[index] as SVGElement;
    for (const property of INLINED) {
      target.style.setProperty(property, computed.getPropertyValue(property));
    }
  });

  const rect = svg.getBoundingClientRect();
  const scale = Math.min(2, MAX_EDGE / Math.max(rect.width, rect.height, 1));
  const width = Math.max(1, Math.round(rect.width * scale));
  const height = Math.max(1, Math.round(rect.height * scale));
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));

  const markup = new view.XMLSerializer().serializeToString(clone);
  const url = view.URL.createObjectURL(new Blob([markup], { type: "image/svg+xml" }));
  try {
    const image = new view.Image();
    image.src = url;
    await image.decode();
    const canvas = svg.ownerDocument.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error(m(msg("This browser cannot draw the plan.")));
    context.fillStyle = view.getComputedStyle(svg.parentElement ?? svg).backgroundColor;
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error(m(msg("The plan could not be encoded as a PNG.")));
    return new File([blob], "nightshift-plan.png", { type: "image/png" });
  } finally {
    view.URL.revokeObjectURL(url);
  }
}
