import { Skeleton } from "@/components/ui/progress";

export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl" aria-busy="true" aria-label="Loading appointments">
      <Skeleton className="h-9 w-32" />
      <Skeleton className="mt-2 h-5 w-96 max-w-full" />
      <div className="mt-6 flex gap-2">
        <Skeleton className="h-9 w-28 rounded-full" />
        <Skeleton className="h-9 w-32 rounded-full" />
      </div>
      <div className="mt-5 grid grid-cols-2 gap-3 lg:grid-cols-[1fr_1fr_2fr]">
        <Skeleton className="h-24 rounded-(--radius-card)" />
        <Skeleton className="h-24 rounded-(--radius-card)" />
        <Skeleton className="col-span-2 h-24 rounded-(--radius-card) lg:col-span-1" />
      </div>
      <Skeleton className="mt-8 h-6 w-24" />
      <div className="mt-3 space-y-3">
        <Skeleton className="h-56 w-full rounded-(--radius-card)" />
        <Skeleton className="h-56 w-full rounded-(--radius-card)" />
      </div>
    </div>
  );
}
