import { Skeleton } from "@/components/ui/progress";

export default function Loading() {
  return (
    <div className="mx-auto max-w-6xl" aria-busy="true" aria-label="Loading the request">
      <Skeleton className="h-5 w-24" />
      <Skeleton className="mt-4 h-9 w-64 max-w-full" />
      <Skeleton className="mt-2 h-5 w-80 max-w-full" />
      <div className="mt-4 flex gap-2">
        <Skeleton className="h-11 w-48" />
        <Skeleton className="h-11 w-48" />
      </div>
      <div className="mt-6 grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-6">
        <div className="space-y-5">
          <Skeleton className="h-64 w-full rounded-(--radius-card)" />
          <Skeleton className="h-80 w-full rounded-(--radius-card)" />
        </div>
        <div className="space-y-5">
          <Skeleton className="h-48 w-full rounded-(--radius-card)" />
          <Skeleton className="h-40 w-full rounded-(--radius-card)" />
        </div>
      </div>
    </div>
  );
}
