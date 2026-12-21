/**
 * The logo, drawn inline so it can move: the same drawing as /favicon.svg, whose beam sweeps round three times when
 * the home page opens, lighting a blip in the outer band at half past four that pulses and fades before the beam comes
 * round again. It ends as the still logo, and stays still for anyone who asks for less motion. The animation is
 * `.radar-logo` in index.css.
 */
export function RadarLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" className={`radar-logo ${className ?? ''}`}>
      <circle cx="16" cy="16" r="14" fill="#1b5fd6" />
      <circle cx="16" cy="16" r="9" fill="none" stroke="#fff" strokeOpacity=".55" strokeWidth="2" />
      <circle cx="16" cy="16" r="4" fill="none" stroke="#fff" strokeOpacity=".8" strokeWidth="2" />
      {/* Half past four, in the middle of the band between the outer ring (out to 10) and the edge (14). */}
      <g className="radar-logo-blip" transform="translate(24.49 24.49)">
        <circle className="radar-logo-echo" r="1.4" fill="none" stroke="#fff" strokeWidth=".6" />
        <circle className="radar-logo-dot" r="1.4" fill="#fff" />
      </g>
      <path className="radar-logo-beam" d="M16 16 25 7" stroke="#fff" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}
