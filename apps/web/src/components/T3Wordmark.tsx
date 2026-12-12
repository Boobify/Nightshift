import type { SVGProps } from "react";

// Nightshift keeps upstream's component name so call sites rebase cleanly; the artwork is
// assets/nightshift/wordmark.svg and icon.svg, with no T3 glyphs.
const NIGHTSHIFT_GOLD = "#e3b341";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="-2 2 358 98" xmlns="http://www.w3.org/2000/svg">
      <g
        fill="none"
        stroke="currentColor"
        strokeWidth="8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M4 66V34M4 48a14 14 0 0 1 28 0V66" />
        <path transform="translate(46)" d="M4 66V34" />
        <path transform="translate(64)" d="M36 34V78A14 14 0 0 1 9 83M36 50a16 16 0 1 1 0-.01" />
        <path transform="translate(114)" d="M4 66V10M4 48a14 14 0 0 1 28 0V66" />
        <path transform="translate(158)" d="M8 16V58a8 8 0 0 0 8 8h4M0 34h20" />
        <path
          transform="translate(188)"
          d="M26 38c-2-3-6-4-11-4c-7 0-11 3-11 8c0 5 4 7 11 8c7 1 11 3 11 8c0 5-4 8-11 8c-5 0-9-1-12-4"
        />
        <path transform="translate(228)" d="M4 66V10M4 48a14 14 0 0 1 28 0V66" />
        <path transform="translate(274)" d="M4 66V34" />
        <path transform="translate(290)" d="M8 66V22a12 12 0 0 1 12-12h4M0 34h20" />
        <path transform="translate(326)" d="M8 16V58a8 8 0 0 0 8 8h4M0 34h20" />
      </g>
      <circle cx="50" cy="18" r="5.5" fill={NIGHTSHIFT_GOLD} />
      <circle cx="278" cy="18" r="5.5" fill={NIGHTSHIFT_GOLD} />
    </svg>
  );
}

/** The app icon's crescent and clock hand in one color, for icon-sized slots. */
export function NightshiftMark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="30 40 190 190" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M104.38 49.82A86 86 0 1 0 206.18 151.62A72 72 0 1 1 104.38 49.82Z"
        fill="currentColor"
      />
      <path d="M122 134L136 70" stroke="currentColor" strokeWidth="18" strokeLinecap="round" />
      <circle cx="122" cy="134" r="13" fill="currentColor" />
    </svg>
  );
}
