import { seatBg, seatColor } from "../model";
import { MODERATOR_ICON, ROLE_ICONS, roleIcon, type RoleIconName } from "../roleIcons";

export function RoleIcon({ name, size = 20 }: { name: RoleIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
      dangerouslySetInnerHTML={{ __html: ROLE_ICONS[name] }}
    />
  );
}

export type AvatarRole = { id?: string; title?: string; icon?: string } | "moderator";

/** A participant's bubble: the role's icon on the seat's colour, with the confidence as a ring around it. */
export function SeatAvatar({ role, color = 0, size = 32, confidence, ring = confidence !== undefined, busy = false }: { role: AvatarRole; color?: number; size?: number; confidence?: number | null; ring?: boolean; busy?: boolean }) {
  const moderator = role === "moderator";
  const tint = moderator ? "var(--green)" : seatColor(color);
  const bubble = (
    <span class={`avatar${moderator ? " mod" : ""}${busy ? " busy" : ""}`} style={`--av:${size}px;--seat:${tint}${moderator ? "" : `;background:${seatBg(color)}`}`} aria-hidden="true">
      <RoleIcon name={moderator ? MODERATOR_ICON : roleIcon(role)} size={Math.round(size * 0.53)} />
    </span>
  );
  if (!ring) return bubble;
  const box = size + 10;
  const r = box / 2 - 1.5;
  const around = 2 * Math.PI * r;
  const part = Math.max(0, Math.min(1, confidence ?? 0));
  return (
    <span class="avatar-ring" style={`--box:${box}px`} aria-hidden="true">
      <svg width={box} height={box} viewBox={`0 0 ${box} ${box}`} fill="none" stroke-width="3">
        <circle cx={box / 2} cy={box / 2} r={r} stroke="var(--track)" />
        {part > 0 && <circle class="arc" cx={box / 2} cy={box / 2} r={r} stroke={tint} stroke-linecap="round" stroke-dasharray={`${around * part} ${around}`} transform={`rotate(-90 ${box / 2} ${box / 2})`} />}
      </svg>
      {bubble}
    </span>
  );
}
