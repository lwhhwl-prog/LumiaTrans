import { useId } from 'react';

interface CrystalBookmarkIconProps {
  filled: boolean;
  className?: string;
}

/**
 * Confirmed Plan A Crystal Bookmark Icon:
 * Set 1 (Faceted Prism Crystal) + Ice-Blue Sapphire/Indigo solid refraction gradient.
 */
export function CrystalBookmarkIcon({ filled, className = 'w-3.5 h-3.5' }: CrystalBookmarkIconProps) {
  const uid = useId().replace(/:/g, '');
  const gradId = `lumina-prism-grad-${uid}`;
  const facetId = `lumina-prism-facet-${uid}`;

  if (!filled) {
    return (
      <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
        <path
          d="M12 2.2L17.6 7.4V16.6L12 21.8L6.4 16.6V7.4L12 2.2Z"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M12 2.4V6.6M12 17.4V21.6M9.3 8.6L12 6.6L14.7 8.6V15.4L12 17.4L9.3 15.4V8.6Z"
          stroke="currentColor"
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeLinejoin="round"
          opacity="0.72"
        />
        <path
          d="M6.6 7.5L9.3 8.6M17.4 7.5L14.7 8.6M6.6 16.5L9.3 15.4M17.4 16.5L14.7 15.4"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          opacity="0.52"
        />
      </svg>
    );
  }

  return (
    <svg viewBox="0 0 24 24" fill="none" className={className} aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="5" y1="2" x2="19" y2="22" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#38BDF8" />
          <stop offset="52%" stopColor="#3B82F6" />
          <stop offset="100%" stopColor="#6366F1" />
        </linearGradient>
        <linearGradient id={facetId} x1="8" y1="5" x2="15" y2="18" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.65" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.08" />
        </linearGradient>
      </defs>
      <path d="M12 2L17.8 7.3V16.7L12 22L6.2 16.7V7.3L12 2Z" fill={`url(#${gradId})`} />
      <path d="M12 2L6.2 7.3L9.3 8.6L12 6.5V2Z" fill="#FFFFFF" fillOpacity="0.34" />
      <path d="M17.8 16.7L12 22V17.4L14.7 15.4L17.8 16.7Z" fill="#0F172A" fillOpacity="0.22" />
      <path d="M12 6.5L14.7 8.6V15.4L12 17.4L9.3 15.4V8.6L12 6.5Z" fill={`url(#${facetId})`} />
      <circle cx="9.6" cy="8.7" r="1.15" fill="#FFFFFF" fillOpacity="0.88" />
    </svg>
  );
}
