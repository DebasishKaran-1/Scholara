import { notFound } from "next/navigation";
import Image from "next/image";

/**
 * A throwaway page for comparing logo-mark concepts side by side before picking one (not linked from the app's nav, and
 * removed entirely once a concept is chosen). Blocked in production so it never ships.
 */

const SIZES = [16, 32, 64, 128, 256] as const;
const CONCEPTS = [
  { id: "concept-4", name: "Graduation cap — original" },
  { id: "concept-4a", name: "Cap — tightened proportions" },
  { id: "concept-4b", name: "Cap — tassel draped from apex" },
  { id: "concept-4c", name: "Cap — bold, no cord" },
  { id: "concept-1", name: "Interlocking arcs (S)" },
  { id: "concept-2", name: "Open book, wide" },
  { id: "concept-3", name: "Three-petal rosette" },
  { id: "concept-5", name: "Open book, flat pages" },
  { id: "concept-6", name: "Quill / pen nib" },
] as const;

export default function BrandPreview() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <main className="min-h-dvh bg-[#0b0b0b] p-10 text-white">
      <h1 className="text-lg font-semibold">Logo concepts</h1>
      <p className="mt-1 text-sm text-white/60">Dev-only preview, not linked from the app. Each mark at 16, 32, 64, 128 and 256px.</p>
      <div className="mt-8 flex flex-col gap-10">
        {CONCEPTS.map(({ id, name }) => (
          <section key={id} className="rounded-xl border border-white/10 p-6">
            <h2 className="mb-5 text-sm font-medium text-white/70">{id} — {name}</h2>
            <div className="flex flex-wrap items-end gap-8">
              {SIZES.map((s) => (
                <div key={s} className="flex flex-col items-center gap-2">
                  <div className="flex items-center justify-center" style={{ width: s, height: s }}>
                    <Image src={`/brand/concepts/${id}.svg`} alt={`${id} at ${s}px`} width={s} height={s} unoptimized />
                  </div>
                  <span className="text-xs text-white/50">{s}px</span>
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    </main>
  );
}
