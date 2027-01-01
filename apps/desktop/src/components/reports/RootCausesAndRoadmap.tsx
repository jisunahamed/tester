import type { CorrelatedRootCause, RoadmapItem } from "@torve-qa/shared";

interface RootCausesAndRoadmapProps {
  rootCauses: CorrelatedRootCause[];
  roadmap: {
    p0: RoadmapItem[];
    p1: RoadmapItem[];
    p2: RoadmapItem[];
  };
}

function RoadmapColumn({
  title,
  badgeClass,
  items,
}: {
  title: string;
  badgeClass: string;
  items: RoadmapItem[];
}) {
  return (
    <div className="rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-3.5">
      <div className="mb-2.5 flex items-center justify-between">
        <span className={`rounded border px-2 py-0.5 font-mono text-[10px] font-bold ${badgeClass}`}>
          {title}
        </span>
        <span className="font-mono text-[10px] text-[#5A7365]">
          {items.length}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="py-3 text-[11px] text-[#555f73]">No items.</p>
      ) : (
        <ul className="space-y-2">
          {items.map((item, idx) => (
            <li
              key={idx}
              className="rounded border border-[#191f2a] bg-[#080E0B] p-2.5 text-xs"
            >
              <div className="font-medium text-white">{item.title}</div>
              <div className="mt-1 text-[11px] text-[#93AB9D]">{item.reason}</div>
              <div className="mt-1.5 font-mono text-[10px] text-emerald-300/80">
                {item.linkedTestCases.join(", ")}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function RootCausesAndRoadmap({
  rootCauses,
  roadmap,
}: RootCausesAndRoadmapProps) {
  return (
    <div className="space-y-4">
      {rootCauses.length > 0 && (
        <div className="space-y-2.5">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-[#E7F2EB]">
            Correlated Root Causes ({rootCauses.length})
          </h3>
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {rootCauses.map((rc) => (
              <div
                key={rc.id}
                className="space-y-2 rounded-xl border border-[rgba(134,239,172,0.09)] bg-[#0E1812] p-4 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="font-semibold text-white">{rc.title}</div>
                  <span className="shrink-0 rounded border border-rose-500/40 bg-rose-500/15 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase text-rose-300">
                    {rc.severity}
                  </span>
                </div>
                <p className="text-[11px] leading-relaxed text-[#93AB9D]">
                  {rc.rootCauseExplanation}
                </p>
                <div className="rounded bg-[#080E0B] px-2.5 py-1.5 text-[11px] text-emerald-200">
                  <strong>Fix:</strong> {rc.suggestedFix}
                </div>
                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[10px] text-[#93AB9D]">
                  {rc.correlatedAgents.map((a) => (
                    <span
                      key={a}
                      className="rounded border border-[rgba(134,239,172,0.14)] bg-[#0E1812] px-1.5 py-0.5"
                    >
                      {a}
                    </span>
                  ))}
                  <span className="ml-auto text-emerald-300/80">
                    {rc.affectedTestCases.join(", ")}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="space-y-2.5">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-[#E7F2EB]">
          Improvement Roadmap
        </h3>
        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          <RoadmapColumn
            title="P0 — Fix Immediately"
            badgeClass="border-rose-500/40 bg-rose-500/15 text-rose-300"
            items={roadmap.p0}
          />
          <RoadmapColumn
            title="P1 — Before Release"
            badgeClass="border-amber-500/40 bg-amber-500/15 text-amber-300"
            items={roadmap.p1}
          />
          <RoadmapColumn
            title="P2 — Polish"
            badgeClass="border-sky-500/40 bg-sky-500/15 text-sky-300"
            items={roadmap.p2}
          />
        </div>
      </div>
    </div>
  );
}
