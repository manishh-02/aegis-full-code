import { motion } from 'framer-motion';
import { Sparkles } from 'lucide-react';

/**
 * The single, official author credit for the entire application.
 * Rendered with a subtle animated shimmer + glow effect, per product
 * requirement: exactly one author identity ("Manish") shown with a
 * premium, eye-catching but tasteful animation — no generic placeholder
 * or third-party author names anywhere in the UI.
 */
export function DevCredit({ size = 'sm', className = '' }: { size?: 'sm' | 'md' | 'lg'; className?: string }) {
  const textSize = size === 'lg' ? 'text-base' : size === 'md' ? 'text-sm' : 'text-[11px]';
  const iconSize = size === 'lg' ? 14 : size === 'md' ? 12 : 10;

  return (
    <motion.span
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, ease: [0.16, 1, 0.3, 1] as const }}
      className={`inline-flex items-center gap-1.5 select-none group ${className}`}
    >
      <Sparkles
        size={iconSize}
        className="text-violet-glow animate-name-glow shrink-0 group-hover:rotate-12 transition-transform duration-300"
      />
      <span className={`font-display font-semibold tracking-wide text-sheen ${textSize}`}>
        Crafted by Manish
      </span>
    </motion.span>
  );
}
