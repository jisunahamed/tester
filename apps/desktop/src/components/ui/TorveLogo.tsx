interface TorveLogoProps {
  size?: number;
  className?: string;
}

export function TorveLogo({ size = 24, className = "" }: TorveLogoProps) {
  const gradId = `torve-grad-${size}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-label="Torve QA logo"
    >
      <defs>
        <linearGradient
          id={gradId}
          x1="4"
          y1="4"
          x2="28"
          y2="28"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#B6FF2E" />
          <stop offset="100%" stopColor="#00F0D0" />
        </linearGradient>
      </defs>
      <rect
        x="1"
        y="1"
        width="30"
        height="30"
        rx="8"
        fill="#0B120E"
        stroke="rgba(134, 239, 172, 0.22)"
        strokeWidth="1"
      />
      <path
        d="M7.5 10.5H24.5L22.2 14.3H18.1V23.5L13.9 21.8V14.3H9.8L7.5 10.5Z"
        fill={`url(#${gradId})`}
      />
    </svg>
  );
}
