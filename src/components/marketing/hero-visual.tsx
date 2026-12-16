import { BellRing, CalendarCheck, Heart, MessageCircle, Send } from "lucide-react";

/** A stylised finished job standing in for the contractor's photo. Drawn, so the page ships no photographs. */
function JobPhoto() {
  return (
    <svg viewBox="0 0 300 330" className="block w-full" aria-hidden="true">
      <defs>
        <linearGradient id="tq-hero-sky" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#b9d8f3" />
          <stop offset="1" stopColor="#fdebd6" />
        </linearGradient>
      </defs>
      <rect width="300" height="330" fill="url(#tq-hero-sky)" />
      <circle cx="238" cy="62" r="24" fill="#fff7e3" />
      <ellipse cx="26" cy="206" rx="40" ry="54" fill="#5e9069" />
      <ellipse cx="282" cy="214" rx="36" ry="46" fill="#6f9f79" />
      <rect y="262" width="300" height="68" fill="#86b47f" />
      <path d="M138 262h24l14 68h-52z" fill="#e7dcc6" />
      <rect x="196" y="92" width="20" height="46" fill="#9a4a2a" />
      <rect x="62" y="158" width="176" height="104" fill="#f7f2e8" />
      <path d="M150 58 36 166h228z" fill="#1c3550" />
      <path d="M150 92 82 158h136z" fill="#efe7d8" />
      <path d="M118 96 92 121M150 58v10M182 96l26 25M72 138l-18 17M228 138l18 17" stroke="#2c4a69" strokeWidth="3" strokeLinecap="round" />
      <circle cx="150" cy="130" r="13" fill="#a6cbe8" stroke="#fff" strokeWidth="3" />
      <rect x="136" y="200" width="28" height="62" rx="2" fill="#f05a1a" />
      <circle cx="158" cy="232" r="2" fill="#fff" />
      <g fill="#a6cbe8" stroke="#fff" strokeWidth="3">
        <rect x="80" y="188" width="38" height="40" rx="2" />
        <rect x="182" y="188" width="38" height="40" rx="2" />
      </g>
      <path d="M99 188v40M201 188v40" stroke="#fff" strokeWidth="2" />
    </svg>
  );
}

/**
 * Hero illustration: what a homeowner sees (an ad made from a job photo) and
 * what the contractor gets from it (an estimate sent, a visit booked). Built
 * from markup only; every figure in it is labelled as an example.
 */
export function HeroVisual() {
  return (
    <div
      role="img"
      aria-label="Illustration: an ad built from a job photo in a phone, an example instant estimate with a price range, and a notice that a visit was booked."
      className="relative mx-auto h-[590px] w-full max-w-[430px] select-none min-[420px]:h-[540px]"
    >
      <div className="absolute left-[18%] top-10 size-72 rounded-full bg-brand/20 blur-3xl" aria-hidden="true" />

      {/* Phone with the ad as it appears in a social feed */}
      <div className="absolute right-0 top-0 w-[252px] rounded-[2.4rem] border-[9px] border-ink bg-surface shadow-pop" aria-hidden="true">
        <div className="absolute left-1/2 top-2 h-4 w-20 -translate-x-1/2 rounded-full bg-ink" />
        <div className="overflow-hidden rounded-[1.8rem]">
          <div className="flex items-center gap-2 px-3 pb-2.5 pt-8">
            <span className="flex size-8 items-center justify-center rounded-full bg-[#16324f] text-[11px] font-bold text-white">YB</span>
            <span className="leading-tight">
              <span className="block text-[12px] font-bold text-ink">Your Business</span>
              <span className="block text-[10px] text-muted">Roof replacement</span>
            </span>
          </div>
          <div className="relative">
            <JobPhoto />
            <div className="absolute inset-x-0 bottom-0 bg-linear-to-t from-[#0f2438] via-[#0f2438]/85 to-transparent px-3.5 pb-3.5 pt-12">
              <p className="text-[10px] font-bold uppercase tracking-[0.14em] text-[#ffb489]">Finished this week</p>
              <p className="mt-0.5 text-[19px] font-extrabold leading-tight tracking-tight text-white">Need a new roof?</p>
              <span className="mt-2.5 inline-flex h-8 items-center rounded-full bg-brand px-3.5 text-[12px] font-bold text-white">Get an instant estimate</span>
            </div>
          </div>
          <div className="flex items-center gap-3.5 px-3.5 pb-1 pt-3 text-ink-2">
            <Heart className="size-[18px]" />
            <MessageCircle className="size-[18px]" />
            <Send className="size-[18px]" />
          </div>
          <div className="space-y-1.5 px-3.5 pb-5 pt-2">
            <div className="h-2 w-4/5 rounded-full bg-sunken" />
            <div className="h-2 w-3/5 rounded-full bg-sunken" />
          </div>
        </div>
      </div>

      {/* New lead, with the post it came from */}
      <div className="absolute left-0 top-[84px] flex items-center gap-2.5 rounded-2xl border border-line bg-surface py-2.5 pl-2.5 pr-4 shadow-pop" aria-hidden="true">
        <span className="flex size-9 items-center justify-center rounded-xl bg-brand-soft text-brand-strong">
          <BellRing className="size-[18px]" />
        </span>
        <span className="leading-tight">
          <span className="block text-[13px] font-bold text-ink">New quote request</span>
          <span className="block text-[11px] text-muted">From your Instagram post</span>
        </span>
      </div>

      {/* The estimate the customer receives */}
      <div className="absolute left-0 top-[330px] w-[236px] rounded-(--radius-card) border border-line bg-surface p-4 shadow-pop" aria-hidden="true">
        <div className="flex items-center justify-between gap-2">
          <p className="text-[11px] font-bold uppercase tracking-wider text-muted">Instant estimate</p>
          <span className="rounded-full bg-sunken px-2 py-0.5 text-[10px] font-semibold text-muted">Example</span>
        </div>
        <p className="mt-2 text-[13px] font-semibold text-ink-2">Roof replacement</p>
        <p className="tabular mt-1 whitespace-nowrap text-[23px] font-extrabold leading-none tracking-tight text-ink">$9,400 – $12,600</p>
        <p className="mt-2 text-[11px] leading-snug text-muted">From your price list. Confirmed after a visit.</p>
        <span className="mt-3 flex h-9 items-center justify-center rounded-(--radius-control) bg-ink text-[13px] font-bold text-white">Book a visit</span>
      </div>

      {/* The booking that follows */}
      <div className="absolute bottom-0 right-2 flex items-center gap-2.5 rounded-full border border-ok/25 bg-surface py-2 pl-2 pr-4 shadow-pop" aria-hidden="true">
        <span className="flex size-8 items-center justify-center rounded-full bg-ok text-white">
          <CalendarCheck className="size-[17px]" />
        </span>
        <span className="leading-tight">
          <span className="block text-[13px] font-bold text-ink">Visit booked</span>
          <span className="block text-[11px] text-muted">Tue · arrives 9–11 am</span>
        </span>
      </div>
    </div>
  );
}
