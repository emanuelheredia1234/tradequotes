import { Skeleton } from "@/components/ui/progress";

/** Same outline as the list, so nothing jumps when the rows arrive. */
export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl" aria-busy="true" aria-label="Loading requests">
      <Skeleton className="h-9 w-32" />
      <Skeleton className="mt-2 h-5 w-72 max-w-full" />
      <div className="mt-6 space-y-4">
        <Skeleton className="h-11 w-full" />
        <div className="flex gap-2">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-9 w-24 rounded-full" />
          ))}
        </div>
        <div className="divide-y divide-line rounded-(--radius-card) border border-line bg-surface">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="space-y-2 px-5 py-4">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-4 w-64 max-w-full" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
