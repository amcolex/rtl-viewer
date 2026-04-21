/**
 * Scope breadcrumb. Click a segment to ascend to that depth.
 */
import { ChevronRight } from "lucide-react";
import { useViewer } from "@/state/store";

export function Breadcrumb() {
  const scopePath = useViewer((s) => s.scopePath);
  const ascendTo = useViewer((s) => s.ascendTo);

  return (
    <nav
      className="flex items-center gap-1 font-mono text-[13px]"
      data-testid="scope-breadcrumb"
    >
      {scopePath.map((seg, i) => {
        const isLast = i === scopePath.length - 1;
        return (
          <span key={i} className="flex items-center gap-1">
            <button
              type="button"
              className={
                isLast
                  ? "text-[var(--color-text)] font-semibold cursor-default"
                  : "text-[var(--color-text-muted)] hover:text-[var(--color-accent)]"
              }
              disabled={isLast}
              onClick={() => !isLast && void ascendTo(i + 1)}
              data-testid={`breadcrumb-${seg}`}
            >
              {seg}
            </button>
            {!isLast && (
              <ChevronRight size={12} className="text-[var(--color-text-dim)]" />
            )}
          </span>
        );
      })}
    </nav>
  );
}
