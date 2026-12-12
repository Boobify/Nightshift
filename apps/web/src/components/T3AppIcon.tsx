import { AppWindowIcon } from "lucide-react";

// The surfaces name T3's real GitHub App ("T3 Code for GitHub"), so they show a generic app glyph:
// neither T3's icon nor Nightshift's.
export function T3AppIcon(props: { readonly className?: string }) {
  return <AppWindowIcon aria-hidden className={props.className} />;
}
