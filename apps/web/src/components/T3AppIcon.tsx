// Nightshift ships its own icon in place of the T3 Code app icon GitHub shows.
import appIconUrl from "../../../../assets/nightshift/icon-180.png";

export function T3AppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
