import { t } from "../i18n";
import { Skel } from "./Skeleton";

/** The hero's shape while the space it names is loading: same height, so nothing below moves. */
export function HeroSkeleton() {
  return (
    <div class="home-hero" aria-busy="true">
      <Skel w={168} h={168} r={84} />
      <Skel w={420} h={30} r={8} class="hero-title-skel" />
      <Skel w={220} h={14} class="hero-sub-skel" />
    </div>
  );
}

/** The whole home screen while panels load: hero, an empty composer and the starters row. */
export function HomeSkeleton({ hint }: { hint: boolean }) {
  return (
    <div class="home home-skel" aria-busy="true" aria-label={t("Loading")}>
      <HeroSkeleton />
      <div class="composer-wrap">
        <div class="composer">
          <span class="q-input-skel">
            <Skel w="46%" h={16} />
          </span>
          <div class="skel-row">
            <Skel w={34} h={34} r={17} />
            <Skel w={150} h={34} r={17} />
            <span style="flex:1" />
            <Skel w={220} h={34} r={17} />
            <Skel w={36} h={36} r={18} />
          </div>
        </div>
        {hint && (
          <div class="librarian-hint">
            <Skel w={15} h={17} r={4} />
            <Skel w="52%" h={12} />
          </div>
        )}
      </div>
      <div class="starters">
        {[120, 118, 122].map((w, i) => (
          <Skel key={i} w={w} h={34} r={17} />
        ))}
      </div>
    </div>
  );
}
