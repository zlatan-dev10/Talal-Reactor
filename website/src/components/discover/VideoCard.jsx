import { Card } from "../ui.jsx";

function formatDuration(seconds) {
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours
    ? `${hours}:${String(minutes % 60).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`
    : `${minutes}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatViews(views) {
  return new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(views || 0) + " views";
}

function relativeDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const days = Math.round((date.getTime() - Date.now()) / 86400000);
  const unit = Math.abs(days) > 365 ? "year" : Math.abs(days) > 30 ? "month" : "day";
  const amount = unit === "year" ? Math.round(days / 365) : unit === "month" ? Math.round(days / 30) : days;
  return new Intl.RelativeTimeFormat(undefined, { numeric: "auto" }).format(amount, unit);
}

export default function VideoCard({ item }) {
  return (
    <a
      href={item.url}
      target="_blank"
      rel="noopener noreferrer"
      className="group block rounded-2xl focus:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      <Card className="h-full overflow-hidden transition-colors duration-150 group-hover:border-white/[0.16]">
        <div className="relative aspect-video overflow-hidden bg-ink-surface2">
          {item.thumb ? (
            <img
              src={item.thumb}
              alt=""
              loading="lazy"
              decoding="async"
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
            />
          ) : null}
          <span className="absolute bottom-2 right-2 rounded bg-black/80 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-white">
            {formatDuration(item.duration)}
          </span>
        </div>
        <div className="p-3.5">
          <h3 className="line-clamp-2 min-h-10 text-[13.5px] font-medium leading-snug text-[#eceef1]">{item.title}</h3>
          <p className="mt-1.5 truncate text-xs text-[#8d94a0]">{item.channel}</p>
          <p className="mt-0.5 text-[11px] tabular-nums text-[#69707c]">
            {formatViews(item.views)}{item.publishedAt ? ` · ${relativeDate(item.publishedAt)}` : ""}
          </p>
        </div>
      </Card>
    </a>
  );
}
