import hydraLogo from "@/assets/icons/hydra.png";
import playniteLogo from "@/assets/icons/playnite.png";

const LOGOS = { hydra: hydraLogo, playnite: playniteLogo };

// Official app icon of a launcher Ascendara can import from
export default function LauncherLogo({ launcher, className = "", ...props }) {
  const src = LOGOS[launcher];
  if (!src) return null;
  return <img src={src} alt="" draggable={false} className={className} {...props} />;
}
