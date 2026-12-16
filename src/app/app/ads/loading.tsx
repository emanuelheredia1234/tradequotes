import { Skeleton } from "@/components/ui/progress";

/** Same outline as the gallery, so nothing jumps when the ads arrive. */
export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl" aria-busy="true" aria-label="Loading ads">
      <Skeleton className="h-9 w-24" />
      <Skeleton className="mt-2 h-5 w-96 max-w-full" />
      <div className="mt-6 flex gap-2 border-b border-line pb-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-9 w-32 rounded-full" />
        ))}
      </div>
      <Skeleton className="mt-6 h-6 w-48" />
      <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="aspect-[4/5] w-full rounded-(--radius-card)" />
        ))}
      </div>
    </div>
  );
}
