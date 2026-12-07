import { useEffect, useRef, useState } from 'react';
import {
  motion,
  useInView,
  useMotionValue,
  useReducedMotion,
  useSpring,
} from 'motion/react';

export const WORKLY_EASE = [0.22, 1, 0.36, 1];

/**
 * Spring-driven numeric count-up inspired by React Bits CountUp.
 * Supports integers and decimal values without layout jitter (uses tabular-nums).
 */
export function CountUp({
  to = 0,
  from = 0,
  decimals = 0,
  prefix = '',
  suffix = '',
  duration = 0.85,
  className = '',
}) {
  const prefersReduced = useReducedMotion();
  const ref = useRef(null);
  const isInView = useInView(ref, { once: true, amount: 0.2 });

  const numericTarget = Number(to);
  const safeTarget = Number.isFinite(numericTarget) ? numericTarget : 0;

  const motionVal = useMotionValue(prefersReduced ? safeTarget : from);
  const springVal = useSpring(motionVal, {
    stiffness: Math.max(80, Math.round(115 / Math.max(duration, 0.4))),
    damping: 22,
    mass: 0.7,
  });

  const formatStatic = (val) => {
    const n = Number.isFinite(val) ? val : 0;
    const fixed = decimals > 0 ? n.toFixed(decimals) : String(Math.round(n));
    return `${prefix}${fixed}${suffix}`;
  };

  const [displayText, setDisplayText] = useState(() => formatStatic(from));

  useEffect(() => {
    if (!prefersReduced && isInView) {
      motionVal.set(safeTarget);
    }
  }, [isInView, safeTarget, prefersReduced, motionVal]);

  useEffect(() => {
    if (prefersReduced) return undefined;
    const unsubscribe = springVal.on('change', (latest) => {
      const n = Number.isFinite(latest) ? latest : 0;
      const fixed = decimals > 0 ? n.toFixed(decimals) : String(Math.round(n));
      setDisplayText(`${prefix}${fixed}${suffix}`);
    });
    return unsubscribe;
  }, [springVal, decimals, prefix, suffix, prefersReduced]);

  return (
    <span ref={ref} className={`workly-count-up ${className}`.trim()}>
      {prefersReduced ? formatStatic(safeTarget) : displayText}
    </span>
  );
}

/**
 * Staggered GPU-composited reveal container (opacity + transform only).
 */
export function FadeInView({
  children,
  delay = 0,
  y = 14,
  className = '',
  as = 'div',
  once = true,
}) {
  const Comp = motion[as] || motion.div;
  return (
    <Comp
      className={className}
      initial={{ opacity: 0, y }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once, amount: 0.12 }}
      transition={{ duration: 0.38, delay, ease: WORKLY_EASE }}
    >
      {children}
    </Comp>
  );
}

/**
 * React Bits–inspired pointer spotlight card surface + subtle hover elevation.
 */
export function SpotlightCard({
  children,
  className = '',
  onClick,
  delay = 0,
  style,
}) {
  const cardRef = useRef(null);
  const prefersReduced = useReducedMotion();

  const handlePointerMove = (e) => {
    if (prefersReduced || !cardRef.current) return;
    const rect = cardRef.current.getBoundingClientRect();
    cardRef.current.style.setProperty('--spotlight-x', `${e.clientX - rect.left}px`);
    cardRef.current.style.setProperty('--spotlight-y', `${e.clientY - rect.top}px`);
  };

  return (
    <motion.div
      ref={cardRef}
      className={`workly-spotlight-card ${className}`.trim()}
      onMouseMove={handlePointerMove}
      onClick={onClick}
      style={style}
      initial={{ opacity: 0, y: 14 }}
      whileInView={{ opacity: 1, y: 0 }}
      viewport={{ once: true, amount: 0.1 }}
      transition={{ duration: 0.34, delay, ease: WORKLY_EASE }}
      whileHover={prefersReduced ? undefined : { y: -3, transition: { duration: 0.18, ease: WORKLY_EASE } }}
    >
      {children}
    </motion.div>
  );
}

/**
 * Crisp non-blocking module transition container when switching views/tabs.
 */
export function SectionTransition({ sectionKey, children, className = '' }) {
  return (
    <motion.div
      key={sectionKey}
      className={className}
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ duration: 0.2, ease: WORKLY_EASE }}
    >
      {children}
    </motion.div>
  );
}

/**
 * Branded animated toast/alert banner with animated status icon.
 */
export function AnimatedStatusBanner({
  type = 'success',
  children,
  className = '',
  style,
  onDismiss,
}) {
  const isError = type === 'error';
  return (
    <motion.div
      className={`workly-animated-banner ${isError ? 'is-error' : 'is-success'} ${className}`.trim()}
      style={style}
      initial={{ opacity: 0, y: -8, scale: 0.985 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, y: -6, scale: 0.985 }}
      transition={{ duration: 0.22, ease: WORKLY_EASE }}
      role={isError ? 'alert' : 'status'}
    >
      <span className="workly-banner-icon" aria-hidden="true">
        {isError ? (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <line x1="12" y1="8" x2="12" y2="12" />
            <line x1="12" y1="16" x2="12.01" y2="16" />
          </svg>
        ) : (
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="9" />
            <motion.path
              d="M8.5 12.5l2.5 2.5 4.8-5"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.35, ease: WORKLY_EASE }}
            />
          </svg>
        )}
      </span>
      <div className="workly-banner-body">{children}</div>
      {onDismiss && (
        <button type="button" className="workly-banner-dismiss" onClick={onDismiss} aria-label="Dismiss notification">
          Dismiss
        </button>
      )}
    </motion.div>
  );
}

/**
 * Shimmer skeleton placeholders for tables, stat grids, and card lists.
 */
export function SkeletonStatsRow({ count = 4 }) {
  return (
    <div className="workly-skeleton-stats-grid" aria-busy="true" aria-label="Loading summary metrics">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="workly-skeleton-card">
          <div className="workly-skeleton-line sm" style={{ width: '55%' }} />
          <div className="workly-skeleton-line lg" style={{ width: '38%', marginTop: 10 }} />
          <div className="workly-skeleton-line xs" style={{ width: '68%', marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}

export function SkeletonTable({ rows = 5, columns = 5 }) {
  return (
    <div className="workly-skeleton-table-wrap" aria-busy="true" aria-label="Loading records">
      <div className="workly-skeleton-table-head">
        {Array.from({ length: columns }).map((_, c) => (
          <div key={c} className="workly-skeleton-line xs" style={{ width: `${65 - (c % 3) * 12}%` }} />
        ))}
      </div>
      {Array.from({ length: rows }).map((_, r) => (
        <div key={r} className="workly-skeleton-table-row">
          {Array.from({ length: columns }).map((__, c) => (
            <div key={c} className="workly-skeleton-line sm" style={{ width: `${72 - ((r + c) % 3) * 14}%` }} />
          ))}
        </div>
      ))}
    </div>
  );
}

export function SkeletonCards({ count = 3 }) {
  return (
    <div className="workly-skeleton-cards-stack" aria-busy="true" aria-label="Loading content">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="workly-skeleton-card">
          <div className="workly-skeleton-card-top">
            <div className="workly-skeleton-pill" />
            <div className="workly-skeleton-pill" style={{ width: 92 }} />
          </div>
          <div className="workly-skeleton-line md" style={{ width: '48%', marginTop: 14 }} />
          <div className="workly-skeleton-line sm" style={{ width: '86%', marginTop: 10 }} />
          <div className="workly-skeleton-line sm" style={{ width: '64%', marginTop: 8 }} />
        </div>
      ))}
    </div>
  );
}

/**
 * Corporate vector illustrations for empty task, document, directory, and attendance states.
 */
export function EmptyStateIllustration({ variant = 'tasks', size = 112 }) {
  return (
    <motion.div
      className="workly-empty-illustration"
      initial={{ opacity: 0, scale: 0.94 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.32, ease: WORKLY_EASE }}
      aria-hidden="true"
    >
      {variant === 'documents' ? (
        <svg width={size} height={size} viewBox="0 0 120 120" fill="none">
          <circle cx="60" cy="60" r="50" fill="#FFF7ED" />
          <circle cx="60" cy="60" r="42" stroke="#FED7AA" strokeDasharray="4 4" strokeWidth="1.5" />
          <rect x="33" y="34" width="44" height="54" rx="8" fill="#FFFFFF" stroke="#242052" strokeWidth="2.2" />
          <path d="M47 26h28l12 12v44a6 6 0 0 1-6 6H47" fill="#F8FAFC" stroke="#CBD5E1" strokeWidth="1.8" />
          <rect x="43" y="48" width="24" height="5" rx="2.5" fill="#242052" />
          <rect x="43" y="59" width="18" height="4" rx="2" fill="#94A3B8" />
          <rect x="43" y="68" width="22" height="4" rx="2" fill="#CBD5E1" />
          <circle cx="82" cy="78" r="14" fill="#F87524" />
          <path d="M77 78h10M82 73v10" stroke="#FFFFFF" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      ) : variant === 'attendance' ? (
        <svg width={size} height={size} viewBox="0 0 120 120" fill="none">
          <circle cx="60" cy="60" r="50" fill="#F1F5F9" />
          <circle cx="60" cy="60" r="36" fill="#FFFFFF" stroke="#242052" strokeWidth="2.4" />
          <circle cx="60" cy="60" r="28" stroke="#E2E8F0" strokeDasharray="3 3" strokeWidth="1.5" />
          <path d="M60 41v19l12 8" stroke="#F87524" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
          <circle cx="60" cy="60" r="4" fill="#242052" />
          <circle cx="88" cy="34" r="12" fill="#10B981" />
          <path d="M83 34l3.2 3.2L93 30.5" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : variant === 'directory' || variant === 'requests' ? (
        <svg width={size} height={size} viewBox="0 0 120 120" fill="none">
          <circle cx="60" cy="60" r="50" fill="#EEF2FF" />
          <rect x="28" y="34" width="64" height="52" rx="10" fill="#FFFFFF" stroke="#242052" strokeWidth="2.2" />
          <circle cx="48" cy="54" r="9" fill="#FFF2EB" stroke="#F87524" strokeWidth="2" />
          <path d="M36 74c2.5-6 7.5-9 12-9s9.5 3 12 9" stroke="#242052" strokeWidth="2.2" strokeLinecap="round" />
          <rect x="65" y="49" width="18" height="4.5" rx="2" fill="#242052" />
          <rect x="65" y="58" width="14" height="4" rx="2" fill="#CBD5E1" />
          <rect x="65" y="67" width="16" height="4" rx="2" fill="#E2E8F0" />
        </svg>
      ) : (
        <svg width={size} height={size} viewBox="0 0 120 120" fill="none">
          <circle cx="60" cy="60" r="50" fill="#FFF7ED" />
          <rect x="31" y="28" width="58" height="66" rx="10" fill="#FFFFFF" stroke="#242052" strokeWidth="2.2" />
          <rect x="46" y="22" width="28" height="11" rx="5.5" fill="#F87524" />
          <rect x="42" y="45" width="10" height="10" rx="3" fill="#FFF2EB" stroke="#F87524" strokeWidth="1.8" />
          <rect x="57" y="47" width="22" height="5.5" rx="2.75" fill="#242052" />
          <rect x="42" y="62" width="10" height="10" rx="3" fill="#F1F5F9" stroke="#CBD5E1" strokeWidth="1.8" />
          <rect x="57" y="64.5" width="20" height="5" rx="2.5" fill="#94A3B8" />
          <rect x="42" y="79" width="35" height="4.5" rx="2.25" fill="#E2E8F0" />
        </svg>
      )}
    </motion.div>
  );
}
