/** Approved A mark with the profile's saved background accent. */
export function ProfileIcon({ color, className }: { color?: string | null; className?: string }) {
  const backgroundColor = color && /^#[0-9a-f]{6}$/i.test(color) ? color : undefined;
  const accent = backgroundColor ?? "#1478F5";
  return (
    <svg aria-hidden="true" viewBox="0 0 512 512" className={className} data-profile-color={backgroundColor ?? "auto"}>
      <rect x="16" y="16" width="480" height="480" rx="112" fill={accent} />
      <g fill="#fff">
        <path d="M164 199C105 199 74 157 77 102c23 29 43 44 80 46l22 39Zm184 0c59 0 90-42 87-97-23 29-43 44-80 46l-22 39Z" />
        <path d="M158 176c29-27 167-27 196 0l-21 121c-6 47-40 80-77 80s-71-33-77-80Z" />
      </g>
      <path d="m189 221 32 11m102-11-32 11" fill="none" stroke={accent} strokeWidth="15" strokeLinecap="round" />
      <rect x="191" y="281" width="130" height="87" rx="42" fill="#B9D9FF" />
      <path d="M231 318v7m50-7v7" stroke={accent} strokeWidth="13" strokeLinecap="round" />
    </svg>
  );
}
