import { Skeleton } from "@/components/ui/progress";

/** Same outline as the ad page: preview on the left, editor on the right. */
export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl" aria-busy="true" aria-label="Loading the ad">
      <Skeleton className="h-5 w-20" />
      <Skeleton className="mt-4 h-4 w-40" />
      <Skeleton className="mt-2 h-9 w-80 max-w-full" />
      <div className="mt-6 grid gap-6 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
        <div className="space-y-3">
          <Skeleton className="h-9 w-full rounded-full" />
          <Skeleton className="mx-auto aspect-[4/5] w-full max-w-[512px] rounded-(--radius-card)" />
        </div>
        <div className="space-y-5">
          <Skeleton className="h-20 w-full rounded-(--radius-card)" />
          <Skeleton className="h-96 w-full rounded-(--radius-card)" />
        </div>
      </div>
    </div>
  );
}
