// ui.jsx - shared UI primitives. Calm dark charcoal theme with subtle hairlines
// and a single muted accent color (no neon gradients or glows).
import React from "react";

function cx(...parts) {
  return parts.filter(Boolean).join(" ");
}

const BUTTON_VARIANTS = {
  primary:
    "bg-accent text-white border border-accent-400/20 shadow-sm hover:bg-accent-400 active:bg-accent-600 focus-visible:ring-accent",
  subtle:
    "bg-white/[0.045] text-slate-200 hover:bg-white/[0.08] border border-white/[0.09] focus-visible:ring-accent",
  ghost:
    "text-slate-400 hover:text-slate-100 hover:bg-white/[0.05] focus-visible:ring-accent",
  danger:
    "bg-rose-500/15 text-rose-300 border border-rose-500/25 hover:bg-rose-500/25 hover:text-rose-200 focus-visible:ring-rose-400",
  outline:
    "border border-accent/50 text-accent-200 hover:bg-accent/10 focus-visible:ring-accent"
};

const BUTTON_SIZES = {
  sm: "px-2.5 py-1.5 text-xs rounded-lg",
  md: "px-3.5 py-2 text-sm rounded-lg",
  lg: "px-5 py-2.5 text-sm rounded-lg"
};

export function Button({
  variant = "subtle",
  size = "md",
  className,
  type = "button",
  as: Tag = "button",
  ...props
}) {
  return (
    <Tag
      type={Tag === "button" ? type : undefined}
      className={cx(
        "inline-flex items-center justify-center gap-2 font-medium transition-colors duration-150",
        "focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-0",
        "disabled:opacity-45 disabled:cursor-not-allowed",
        BUTTON_VARIANTS[variant] || BUTTON_VARIANTS.subtle,
        BUTTON_SIZES[size] || BUTTON_SIZES.md,
        className
      )}
      {...props}
    />
  );
}

export function Card({ className, children, hover = false, ...props }) {
  return (
    <div
      className={cx(
        "tr-card rounded-xl border border-white/[0.075] bg-ink-surface shadow-card",
        hover && "tlr-card-hover",
        className
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, right, className }) {
  return (
    <div className={cx("flex items-start justify-between gap-4 px-5 pt-5 pb-3.5", className)}>
      <div>
        <h2 className="text-[15px] font-semibold tracking-[-0.01em] text-[#eceef1]">{title}</h2>
        {subtitle ? <p className="mt-0.5 text-xs leading-relaxed text-[#8d94a0]">{subtitle}</p> : null}
      </div>
      {right}
    </div>
  );
}

export function Badge({ children, tone = "accent", className }) {
  const tones = {
    accent: "bg-accent/12 text-accent-200 border-accent/25",
    sky: "bg-white/[0.05] text-slate-200 border-white/[0.09]",
    green: "bg-emerald-500/10 text-emerald-300 border-emerald-500/20",
    slate: "bg-white/[0.04] text-[#a0a7b2] border-white/[0.08]",
    amber: "bg-amber-500/10 text-amber-300 border-amber-500/20"
  };
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium",
        tones[tone] || tones.accent,
        className
      )}
    >
      {children}
    </span>
  );
}

/** Accessible on/off switch with a label and optional description. */
export function Toggle({ checked, onChange, label, description, id }) {
  const inputId = id || (label ? "tg-" + label.replace(/\s+/g, "-").toLowerCase() : undefined);
  return (
    <label htmlFor={inputId} className="flex cursor-pointer items-start justify-between gap-3">
      <span className="min-w-0">
        <span className="block text-sm text-[#e3e6ea]">{label}</span>
        {description ? <span className="mt-0.5 block text-xs leading-relaxed text-[#7e8591]">{description}</span> : null}
      </span>
      <span className="relative mt-0.5 inline-flex h-[22px] w-10 shrink-0 items-center rounded-full focus-within:ring-2 focus-within:ring-accent/60">
        <input
          id={inputId}
          type="checkbox"
          className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
          checked={!!checked}
          onChange={(e) => onChange && onChange(e.target.checked)}
        />
        <span className="pointer-events-none h-[22px] w-10 rounded-full bg-white/[0.11] transition-colors peer-checked:bg-accent" />
        <span className="pointer-events-none absolute left-[3px] h-4 w-4 rounded-full bg-[#f4f5f7] shadow-sm transition-transform peer-checked:translate-x-[18px]" />
      </span>
    </label>
  );
}

/** Labelled text/number/textarea input. */
export function Field({ label, hint, className, as = "input", ...props }) {
  const inputCls =
    "w-full rounded-lg border border-white/[0.09] bg-ink-surface2 px-3 py-2 text-sm text-[#eceef1] " +
    "placeholder:text-[#666d78] transition-colors focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/25";
  return (
    <label className={cx("block", className)}>
      {label ? <span className="mb-1.5 block text-xs font-medium text-[#c0c6cf]">{label}</span> : null}
      {as === "textarea" ? (
        <textarea className={cx(inputCls, "resize-y")} {...props} />
      ) : (
        <input className={inputCls} {...props} />
      )}
      {hint ? <span className="mt-1.5 block text-[11px] text-[#787f8b]">{hint}</span> : null}
    </label>
  );
}

/** Labelled native select. `options` may be strings or {value,label}. */
export function Select({ label, options = [], className, ...props }) {
  return (
    <label className={cx("block", className)}>
      {label ? <span className="mb-1.5 block text-xs font-medium text-[#c0c6cf]">{label}</span> : null}
      <select
        className="w-full rounded-lg border border-white/[0.09] bg-ink-surface2 px-3 py-2 text-sm text-[#eceef1] transition-colors focus:border-accent/60 focus:outline-none focus:ring-2 focus:ring-accent/25"
        {...props}
      >
        {options.map((o) => {
          const val = typeof o === "string" ? o : o.value;
          const lbl = typeof o === "string" ? o : o.label;
          return (
            <option key={val} value={val}>
              {lbl}
            </option>
          );
        })}
      </select>
    </label>
  );
}

export function EmptyState({ title, description, action, icon }) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-white/[0.11] bg-white/[0.015] px-6 py-14 text-center">
      {icon ? <div className="text-slate-400">{icon}</div> : null}
      <h3 className="text-[15px] font-semibold text-[#eceef1]">{title}</h3>
      {description ? <p className="max-w-md text-sm leading-relaxed text-[#8d94a0]">{description}</p> : null}
      {action ? <div className="mt-1">{action}</div> : null}
    </div>
  );
}

export function ProgressBar({ value = 0, max = 1, className }) {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  return (
    <div className={cx("h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]", className)}>
      <div
        className="h-full rounded-full bg-accent transition-all duration-200"
        style={{ width: pct + "%" }}
      />
    </div>
  );
}

export { cx };
