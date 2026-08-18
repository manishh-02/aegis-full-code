/**
 * Shared decorative animated backdrop — a soft radial glow wash plus a
 * fading grid, used behind full-bleed pages (Login, Overview hero, etc).
 * Purely presentational and pointer-events-none so it never interferes
 * with interaction.
 */
export function AnimatedBackground({ variant = 'default' }: { variant?: 'default' | 'dense' }) {
  return (
    <div className="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      <div className="absolute inset-0 bg-aegis-radial" />
      <div className="absolute inset-0 grid-fade opacity-40" />
      <div className="absolute -top-24 -left-24 w-96 h-96 rounded-full bg-accent/10 blur-3xl animate-float" />
      <div className="absolute top-1/3 -right-32 w-[28rem] h-[28rem] rounded-full bg-violet-glow/10 blur-3xl animate-float-delayed" />
      {variant === 'dense' && (
        <div className="absolute bottom-0 left-1/3 w-72 h-72 rounded-full bg-sky-500/10 blur-3xl animate-float" />
      )}
    </div>
  );
}
