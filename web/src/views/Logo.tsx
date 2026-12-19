/** "Round table": three seats around a ring, the moderator in the middle. */
export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="32" r="22" fill="none" stroke="currentColor" stroke-width="3" />
      <circle cx="32" cy="10" r="6.5" fill="var(--blue)" />
      <circle cx="51.05" cy="43" r="6.5" fill="var(--orange)" />
      <circle cx="12.95" cy="43" r="6.5" fill="var(--purple)" />
      <circle cx="32" cy="32" r="5" fill="var(--green)" />
    </svg>
  );
}
