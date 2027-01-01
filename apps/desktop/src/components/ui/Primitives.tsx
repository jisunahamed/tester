import type {
  ButtonHTMLAttributes,
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { Loader2 } from "lucide-react";

type ButtonVariant = "primary" | "secondary" | "ghost" | "danger";
type ButtonSize = "xs" | "sm" | "md";

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
}

const BTN_VARIANT: Record<ButtonVariant, string> = {
  primary:
    "bg-[#22C55E] text-[#04110A] font-semibold border border-[#4ADE80]/40 shadow-[inset_0_1px_0_rgba(255,255,255,0.28)] hover:bg-[#34D399] active:bg-[#16A34A]",
  secondary:
    "bg-[#0E1812] text-[#E7F2EB] font-medium border border-[rgba(134,239,172,0.14)] hover:bg-[#14231B] hover:border-[rgba(74,222,128,0.30)]",
  ghost:
    "bg-transparent text-[#93AB9D] font-medium border border-transparent hover:bg-[#14231B]/70 hover:text-[#E7F2EB]",
  danger:
    "bg-[#F87171]/12 text-[#FCA5A5] font-medium border border-[#F87171]/35 hover:bg-[#F87171]/20",
};

const BTN_SIZE: Record<ButtonSize, string> = {
  xs: "h-7 px-2.5 text-[11px] gap-1.5 rounded-lg",
  sm: "h-[34px] px-3 text-xs gap-1.5 rounded-lg",
  md: "h-10 px-4 text-xs gap-2 rounded-xl",
};

export function Button({
  variant = "secondary",
  size = "sm",
  loading = false,
  disabled,
  className = "",
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      disabled={disabled || loading}
      className={`inline-flex shrink-0 items-center justify-center whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${BTN_VARIANT[variant]} ${BTN_SIZE[size]} ${className}`}
      {...props}
    >
      {loading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
      {children}
    </button>
  );
}

type BadgeTone = "neutral" | "emerald" | "amber" | "crimson" | "sky" | "violet";

const BADGE_TONE: Record<BadgeTone, string> = {
  neutral:
    "bg-[#14231B]/70 text-[#93AB9D] border-[rgba(134,239,172,0.12)]",
  emerald:
    "bg-[#22C55E]/12 text-[#34D399] border-[#22C55E]/30",
  amber:
    "bg-[#FBBF24]/12 text-[#FBBF24] border-[#FBBF24]/30",
  crimson:
    "bg-[#F87171]/12 text-[#F87171] border-[#F87171]/30",
  sky:
    "bg-[#38BDF8]/12 text-[#38BDF8] border-[#38BDF8]/30",
  violet:
    "bg-[#A78BFA]/12 text-[#C4B5FD] border-[#A78BFA]/30",
};

const DOT_TONE: Record<BadgeTone, string> = {
  neutral: "bg-[#93AB9D]",
  emerald: "bg-[#34D399]",
  amber: "bg-[#FBBF24]",
  crimson: "bg-[#F87171]",
  sky: "bg-[#38BDF8]",
  violet: "bg-[#A78BFA]",
};

export function Badge({
  tone = "neutral",
  dot = false,
  pulse = false,
  className = "",
  children,
}: {
  tone?: BadgeTone;
  dot?: boolean;
  pulse?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${BADGE_TONE[tone]} ${className}`}
    >
      {dot && (
        <span
          className={`h-1.5 w-1.5 rounded-full ${DOT_TONE[tone]} ${
            pulse ? "animate-pulse-dot" : ""
          }`}
        />
      )}
      {children}
    </span>
  );
}

export function Panel({
  title,
  subtitle,
  action,
  className = "",
  children,
}: {
  title?: string;
  subtitle?: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`rounded-xl border border-[rgba(134,239,172,0.08)] bg-[#0E1812] ${className}`}
    >
      {(title || action) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[rgba(134,239,172,0.08)] px-4 py-3">
          <div>
            {title && (
              <h3 className="text-xs font-semibold tracking-tight text-[#E7F2EB]">
                {title}
              </h3>
            )}
            {subtitle && (
              <p className="mt-0.5 text-[11px] text-[#5A7365]">{subtitle}</p>
            )}
          </div>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

export const Card = Panel;

export function Input({
  mono = false,
  className = "",
  ...props
}: InputHTMLAttributes<HTMLInputElement> & { mono?: boolean }) {
  return (
    <input
      className={`w-full rounded-lg border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 text-xs text-[#E7F2EB] placeholder-[#5A7365] transition focus:border-[#34D399]/60 focus:outline-none ${
        mono ? "font-mono text-[11px]" : ""
      } ${className}`}
      {...props}
    />
  );
}

export function Textarea({
  mono = false,
  className = "",
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement> & { mono?: boolean }) {
  return (
    <textarea
      className={`w-full rounded-lg border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-3 py-2 text-xs text-[#E7F2EB] placeholder-[#5A7365] transition focus:border-[#34D399]/60 focus:outline-none ${
        mono ? "font-mono text-[11px]" : ""
      } ${className}`}
      {...props}
    />
  );
}

export function Select({
  mono = false,
  className = "",
  children,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { mono?: boolean }) {
  return (
    <select
      className={`rounded-lg border border-[rgba(134,239,172,0.14)] bg-[#080E0B] px-2.5 py-1.5 text-xs text-[#E7F2EB] transition focus:border-[#34D399]/60 focus:outline-none ${
        mono ? "font-mono text-[11px]" : ""
      } ${className}`}
      {...props}
    >
      {children}
    </select>
  );
}

export function SegmentedControl<T extends string>({
  value,
  onChange,
  options,
  className = "",
}: {
  value: T;
  onChange: (next: T) => void;
  options: Array<{ value: T; label: string; icon?: ReactNode }>;
  className?: string;
}) {
  return (
    <div
      className={`inline-flex items-center gap-0.5 rounded-lg border border-[rgba(134,239,172,0.1)] bg-[#080E0B] p-0.5 ${className}`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
              active
                ? "bg-[#14231B] text-[#E7F2EB] shadow-sm ring-1 ring-[rgba(74,222,128,0.22)]"
                : "text-[#93AB9D] hover:text-[#E7F2EB]"
            }`}
          >
            {opt.icon}
            <span>{opt.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className = "",
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={`flex flex-col items-center justify-center rounded-2xl border border-[rgba(134,239,172,0.08)] bg-[#0E1812]/70 px-6 py-14 text-center ${className}`}
    >
      <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-[rgba(134,239,172,0.18)] bg-[#0B120E] text-[#34D399]">
        {icon}
      </div>
      <h2 className="text-sm font-semibold text-[#E7F2EB]">{title}</h2>
      <p className="mt-1.5 max-w-md text-xs leading-relaxed text-[#93AB9D]">
        {description}
      </p>
      {action && <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">{action}</div>}
    </div>
  );
}
