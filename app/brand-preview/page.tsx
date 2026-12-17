import { notFound } from "next/navigation";
import Image from "next/image";

/**
 * A throwaway page for comparing logo-mark concepts side by side before picking one (not linked from the app's nav, and
 * removed entirely once a concept is chosen). Blocked in production so it never ships.
 */

const SIZES = [16, 32, 64, 128, 256] as const;
const CONCEPTS = ["concept-1", "concept-2", "concept-3"] as const;

export default function BrandPreview() {
  if (process.env.NODE_ENV === "production") notFound();
  return (
    <main className="min-h-dvh bg-[#0b0b0b] p-10 text-white">
      <h1 className="text-lg font-semibold">Logo concepts</h1>
      <p className="mt-1 text-sm text-white/60">Dev-only preview, not linked from the app. Each mark at 16, 32, 64, 128 and 256px.</p>
      <div className="mt-8 flex flex-col gap-10">
        {CONCEPTS.map((c) => (
          <section key={c} className="rounded-xl border border-white/10 p-6">
            <h2 className="mb-5 text-sm font-medium text-white/70">{c}</h2>
            <div className="flex flex-wrap items-end gap-8">
              {SIZES.map((s) => (
                <div key={s} className="flex flex-col items-center gap-2">
                  <div className="flex items-center justify-center" style={{ width: s, height: s }}>
                    <Image src={`/brand/concepts/${c}.svg`} alt={`${c} at ${s}px`} width={s} height={s} unoptimized />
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
