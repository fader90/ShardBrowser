import { cn } from "@proxyshard/shardx-ui-kit";
import { useT } from "../i18n";

/** Profile accent: the window icon and the omnibox pill. "" = derive from the
 *  name, which is what the browser does on its own. */
export const PROFILE_COLORS = [
  "#2FCB80", "#12B76A", "#0BA5EC", "#3B82F6", "#724FFF", "#9E5BFF",
  "#E040C8", "#EC4899", "#F04438", "#F97316", "#EAB308", "#84CC16",
];

export function ColorSwatches({
  value, onChange, label,
}: {
  value: string;
  onChange: (v: string) => void;
  label?: string;
}) {
  const t = useT();
  const backgroundColor = /^#[0-9a-f]{6}$/i.test(value) ? value : undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        {label && <span className="text-label-base font-medium text-text-strong-900">{label}</span>}
        <svg aria-hidden="true" viewBox="0 0 512 512" className="size-8 shrink-0 overflow-hidden rounded-8">
          <defs>
            <linearGradient id="profile-bull-preview" x1="70" y1="85" x2="455" y2="445" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#21D4CF" />
              <stop offset="0.25" stopColor="#3876F5" />
              <stop offset="0.5" stopColor="#8251EE" />
              <stop offset="0.76" stopColor="#EF65AA" />
              <stop offset="1" stopColor="#FFB35C" />
            </linearGradient>
          </defs>
          <rect x="16" y="16" width="480" height="480" rx="112" fill={backgroundColor ?? "url(#profile-bull-preview)"} />
          <g fill="#FFFFFF">
            <path d="M186 182C148 184 119 161 110 119C87 150 88 194 116 218C133 233 155 238 180 234Z" />
            <path d="M326 182C364 184 393 161 402 119C425 150 424 194 396 218C379 233 357 238 332 234Z" />
            <path d="M181 216C164 199 141 197 125 205C131 228 149 242 175 240Z" />
            <path d="M331 216C348 199 371 197 387 205C381 228 363 242 337 240Z" />
            <path d="M256 156C210 156 177 178 169 212C162 244 174 273 191 299L202 320H310L321 299C338 273 350 244 343 212C335 178 302 156 256 156Z" />
            <rect x="183" y="280" width="146" height="101" rx="48" />
          </g>
          <g fill="#40356F">
            <path d="M195 234C207 231 219 234 225 241C222 250 212 253 203 249C198 247 195 241 195 234Z" />
            <path d="M317 234C305 231 293 234 287 241C290 250 300 253 309 249C314 247 317 241 317 234Z" />
            <ellipse cx="226" cy="329" rx="10" ry="14" transform="rotate(-18 226 329)" />
            <ellipse cx="286" cy="329" rx="10" ry="14" transform="rotate(18 286 329)" />
          </g>
        </svg>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          title={t("colorSwatches.autoTitle")}
          onClick={() => onChange("")}
          className={cn(
            "grid size-6 place-items-center rounded-full text-[9px] font-bold text-text-sub-600 ring-1 ring-inset transition-[box-shadow]",
            value === ""
              ? "ring-2 ring-primary-base"
              : "ring-stroke-soft-200 hover:ring-stroke-sub-300",
          )}
        >
          A
        </button>
        {PROFILE_COLORS.map((c) => (
          <button
            key={c}
            type="button"
            title={c}
            onClick={() => onChange(c)}
            style={{ background: c }}
            className={cn(
              "size-6 rounded-full transition-[box-shadow]",
              value.toLowerCase() === c.toLowerCase()
                ? "ring-2 ring-text-strong-950 ring-offset-2 ring-offset-bg-weak-50"
                : "ring-1 ring-inset ring-black/10 hover:ring-black/25",
            )}
          />
        ))}
      </div>
    </div>
  );
}
