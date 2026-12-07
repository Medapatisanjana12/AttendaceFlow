import React from 'react';

export const COMPANY_LOGO_SRC = '/assets/company-logo.jpg';

/**
 * Reusable official AI Markvent / Workly brand logo component.
 * Preserves the exact original logo asset, aspect ratio (335:597), and quality across all viewports.
 */
export default function BrandLogo({
  variant = 'landing', // 'landing' | 'footer' | 'auth' | 'sidebar' | 'mobile-header' | 'mobile-topbar'
  theme = 'light',     // 'light' | 'dark'
  showText = true,
  title = 'Workly',
  badge = '',
  href,
  onClick,
  className = '',
  titleAttr = 'AI Markvent — Workly',
}) {
  const inner = (
    <>
      <span className={`workly-logo-frame theme-${theme} variant-${variant}`}>
        <img
          src={COMPANY_LOGO_SRC}
          alt="AI Markvent company logo"
          width={335}
          height={597}
          className="workly-logo-img"
          loading="eager"
          decoding="async"
        />
      </span>
      {showText && (
        <span className={`workly-logo-text-group variant-${variant} theme-${theme}`}>
          <span className="workly-logo-title">{title}</span>
          {badge && <span className="workly-logo-badge">{badge}</span>}
        </span>
      )}
    </>
  );

  const rootClass = `workly-brand-logo variant-${variant} theme-${theme} ${className}`.trim();

  if (href) {
    return (
      <a
        href={href}
        onClick={onClick}
        className={rootClass}
        title={titleAttr}
        aria-label={titleAttr}
      >
        {inner}
      </a>
    );
  }

  return (
    <div
      className={rootClass}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick(e);
              }
            }
          : undefined
      }
      title={onClick ? titleAttr : undefined}
    >
      {inner}
    </div>
  );
}
