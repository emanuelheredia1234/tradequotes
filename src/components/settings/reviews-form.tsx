"use client";

import {
  MessageSquareQuote,
  Pencil,
  Plus,
  Star,
  Tag,
  Trash2,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import {
  Badge,
  Card,
  CardBody,
  CardHeader,
  EmptyState,
  Notice,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Select, Switch, Textarea } from "@/components/ui/field";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import {
  LIMITS,
  REVIEW_SOURCES,
  reviewSourceLabel,
  type OffersSectionData,
  type ReviewsSectionData,
} from "@/lib/dto/settings";
import type { Offer, Review } from "@/lib/types";
import { SaveBar } from "./save-bar";
import { useSectionForm } from "./use-section-form";

interface Props {
  reviews: ReviewsSectionData;
  offers: OffersSectionData;
  /** Today in the business time zone (yyyy-mm-dd), to mark offers that have ended. */
  today: string;
}

function Stars({ rating, className }: { rating: number; className?: string }) {
  return (
    <span
      className={cn("inline-flex items-center gap-0.5", className)}
      role="img"
      aria-label={`${rating} out of 5 stars`}
    >
      {[1, 2, 3, 4, 5].map((n) => (
        <Star
          key={n}
          className={cn(
            "size-4",
            n <= rating
              ? "fill-amber-400 text-amber-400"
              : "fill-none text-line-strong",
          )}
          aria-hidden="true"
        />
      ))}
    </span>
  );
}

function StarPicker({
  value,
  onChange,
  error,
}: {
  value: number;
  onChange(rating: number): void;
  error: string | null;
}) {
  return (
    <fieldset>
      <legend className="text-sm font-semibold text-ink">Stars</legend>
      <div className="mt-1.5 flex gap-1">
        {[1, 2, 3, 4, 5].map((n) => (
          <label
            key={n}
            className="cursor-pointer rounded-lg p-1.5 has-focus-visible:ring-4 has-focus-visible:ring-(--brand)/25"
          >
            <input
              type="radio"
              name="review-stars"
              value={n}
              checked={value === n}
              onChange={() => onChange(n)}
              className="sr-only"
            />
            <span className="sr-only">{n === 1 ? "1 star" : `${n} stars`}</span>
            <Star
              className={cn(
                "size-8",
                n <= value
                  ? "fill-amber-400 text-amber-400"
                  : "fill-none text-line-strong",
              )}
              aria-hidden="true"
            />
          </label>
        ))}
      </div>
      {error ? (
        <p role="alert" className="mt-1 text-sm font-medium text-danger">
          {error}
        </p>
      ) : null}
    </fieldset>
  );
}

const emptyReview = (): Review => ({
  author: "",
  text: "",
  rating: 5,
  source: "google",
});

/** Adds or edits one review. The page's Save button stores the list. */
function ReviewDialog({
  review,
  open,
  onClose,
  onDone,
}: {
  review: Review | null;
  open: boolean;
  onClose(): void;
  onDone(review: Review): void;
}) {
  const [draft, setDraft] = useState<Review>(review ?? emptyReview());
  const [problems, setProblems] = useState<
    Partial<Record<keyof Review, string>>
  >({});

  function done(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    event.stopPropagation();
    const next: Partial<Record<keyof Review, string>> = {};
    if (!draft.author.trim())
      next.author = "Enter the reviewer's name as it appears on the review.";
    if (!draft.text.trim())
      next.text = "Paste the review exactly as it was written.";
    setProblems(next);
    if (Object.keys(next).length) return;
    onDone({ ...draft, author: draft.author.trim(), text: draft.text.trim() });
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={review ? "Edit review" : "Add a review"}
      description="Copy it exactly as the customer wrote it, typos included."
      size="lg"
    >
      <form id="review-dialog" onSubmit={done} noValidate className="space-y-5">
        <Field
          label="Reviewer's name"
          htmlFor="review-author"
          error={problems.author ?? null}
          hint="As shown on the review, for example Karen M."
        >
          <Input
            id="review-author"
            dir="auto"
            value={draft.author}
            maxLength={LIMITS.reviewAuthor}
            onChange={(e) => setDraft({ ...draft, author: e.target.value })}
            invalid={Boolean(problems.author)}
            autoFocus
          />
        </Field>
        <Field
          label="The review, word for word"
          htmlFor="review-text"
          error={problems.text ?? null}
        >
          <Textarea
            id="review-text"
            dir="auto"
            rows={5}
            value={draft.text}
            maxLength={LIMITS.reviewText}
            onChange={(e) => setDraft({ ...draft, text: e.target.value })}
            invalid={Boolean(problems.text)}
          />
        </Field>
        <div className="grid gap-5 sm:grid-cols-2">
          <StarPicker
            value={draft.rating}
            onChange={(rating) => setDraft({ ...draft, rating })}
            error={null}
          />
          <Field label="Where it was posted" htmlFor="review-source">
            <Select
              id="review-source"
              value={draft.source}
              onChange={(e) => setDraft({ ...draft, source: e.target.value })}
            >
              {REVIEW_SOURCES.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit">
            {review ? "Update review" : "Add review"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function ReviewsForm({
  reviews: initialReviews,
  offers: initialOffers,
  today,
}: Props) {
  const reviews = useSectionForm("reviews", initialReviews);
  const offers = useSectionForm("offers", initialOffers);
  const toast = useToast();
  // Which review the dialog edits: an index, "new", or closed.
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [dialogKey, setDialogKey] = useState(0);
  const pending = reviews.pending || offers.pending;
  const dirty = reviews.dirty || offers.dirty;
  const error = reviews.error ?? offers.error;
  const list = reviews.value.reviews;
  const rating = reviews.value.rating;

  function openDialog(target: number | "new") {
    setDialogKey((k) => k + 1);
    setEditing(target);
  }

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // Each part is its own section on the server; both are saved when both changed.
    const okReviews = reviews.dirty ? await reviews.save() : true;
    const okOffers = offers.dirty ? await offers.save() : true;
    if (okReviews && okOffers) toast.success("Reviews and offers saved");
  }

  const setOffer = (index: number, patch: Partial<Offer>) =>
    offers.update({
      offers: offers.value.offers.map((o, i) =>
        i === index ? { ...o, ...patch } : o,
      ),
    });

  return (
    <>
      <form onSubmit={onSubmit} noValidate className="max-w-3xl space-y-6">
        <Card>
          <CardHeader
            title="Reviews"
            description="Shown on your quote page and used in review ads."
            action={
              <Button
                size="sm"
                variant="secondary"
                className="h-11"
                onClick={() => openDialog("new")}
                disabled={list.length >= LIMITS.reviews}
                icon={<Plus className="size-4" aria-hidden="true" />}
              >
                Add a review
              </Button>
            }
          />
          <CardBody className="space-y-4">
            <Notice tone="info">
              Only enter real reviews from real customers, exactly as they were
              written. Never edit, combine or make one up: ads quote them word
              for word.
            </Notice>
            {reviews.errorsUnder("reviews").length && !list.length ? (
              <Notice tone="danger">{reviews.errorsUnder("reviews")[0]}</Notice>
            ) : null}
            {list.length ? (
              <ul className="divide-y divide-line rounded-(--radius-control) border border-line">
                {list.map((review, index) => {
                  const problems = reviews.errorsUnder(`reviews.${index}`);
                  return (
                    <li
                      key={index}
                      className={cn(
                        "flex gap-3 p-4",
                        problems.length && "bg-danger-soft/50",
                      )}
                    >
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                          <Stars rating={review.rating} />
                          {/* Reviews are quoted in whatever language they were written; dir="auto" keeps Arabic or Hebrew punctuation in place. */}
                          <span dir="auto" className="text-sm font-semibold text-ink">
                            {review.author}
                          </span>
                          <Badge>{reviewSourceLabel(review.source)}</Badge>
                        </div>
                        <p dir="auto" className="line-clamp-3 whitespace-pre-line text-sm leading-relaxed text-ink-2">
                          {review.text}
                        </p>
                        {problems.map((p) => (
                          <p
                            key={p}
                            role="alert"
                            className="text-sm font-medium text-danger"
                          >
                            {p}
                          </p>
                        ))}
                      </div>
                      <div className="flex shrink-0 flex-col gap-1 sm:flex-row">
                        <Button
                          variant="ghost"
                          className="size-11 px-0"
                          aria-label={`Edit the review by ${review.author}`}
                          onClick={() => openDialog(index)}
                        >
                          <Pencil className="size-[18px]" aria-hidden="true" />
                        </Button>
                        <Button
                          variant="ghost"
                          className="size-11 px-0 hover:text-danger"
                          aria-label={`Delete the review by ${review.author}`}
                          onClick={() =>
                            reviews.update({
                              reviews: list.filter((_, i) => i !== index),
                            })
                          }
                        >
                          <Trash2 className="size-[18px]" aria-hidden="true" />
                        </Button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <EmptyState
                icon={
                  <MessageSquareQuote className="size-6" aria-hidden="true" />
                }
                title="No reviews yet"
                action={
                  <Button
                    variant="secondary"
                    onClick={() => openDialog("new")}
                    icon={<Plus className="size-4" aria-hidden="true" />}
                  >
                    Add your first review
                  </Button>
                }
              >
                Copy a few of your best reviews from Google, Facebook or
                wherever customers posted them. They appear on your quote page
                and in ads.
              </EmptyState>
            )}
            {list.length >= LIMITS.reviews ? (
              <p className="text-sm text-muted">{`You can keep up to ${LIMITS.reviews} reviews. Delete one to add another.`}</p>
            ) : null}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Overall rating"
            description="The average and number of reviews from one site, as that site shows them today."
          />
          <CardBody className="space-y-5">
            <Switch
              id="has-rating"
              label="Show an overall rating"
              description="Only ratings of 4 or more are shown on your quote page and in ads."
              checked={rating !== null}
              onChange={(e) =>
                reviews.update({
                  rating: e.target.checked
                    ? { value: 5, count: 1, source: "google" }
                    : null,
                })
              }
            />
            {rating ? (
              <div className="grid gap-5 sm:grid-cols-3">
                <Field
                  label="Average stars"
                  htmlFor="rating-value"
                  error={reviews.fieldError("rating.value")}
                >
                  <Input
                    id="rating-value"
                    type="number"
                    inputMode="decimal"
                    min={1}
                    max={5}
                    step={0.1}
                    value={Number.isFinite(rating.value) ? rating.value : ""}
                    onChange={(e) =>
                      reviews.update({
                        rating: { ...rating, value: e.target.valueAsNumber },
                      })
                    }
                    invalid={Boolean(reviews.fieldError("rating.value"))}
                  />
                </Field>
                <Field
                  label="Number of reviews"
                  htmlFor="rating-count"
                  error={reviews.fieldError("rating.count")}
                >
                  <Input
                    id="rating-count"
                    type="number"
                    inputMode="numeric"
                    min={1}
                    step={1}
                    value={Number.isFinite(rating.count) ? rating.count : ""}
                    onChange={(e) =>
                      reviews.update({
                        rating: { ...rating, count: e.target.valueAsNumber },
                      })
                    }
                    invalid={Boolean(reviews.fieldError("rating.count"))}
                  />
                </Field>
                <Field
                  label="On"
                  htmlFor="rating-source"
                  error={reviews.fieldError("rating.source")}
                >
                  <Select
                    id="rating-source"
                    value={rating.source}
                    onChange={(e) =>
                      reviews.update({
                        rating: { ...rating, source: e.target.value },
                      })
                    }
                  >
                    {REVIEW_SOURCES.filter((s) => s.id !== "manual").map(
                      (s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ),
                    )}
                  </Select>
                </Field>
              </div>
            ) : null}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Offers"
            description="Ads mention an offer only when it is listed here. Offers stop being used the day after they end."
            action={
              <Button
                size="sm"
                variant="secondary"
                className="h-11"
                disabled={offers.value.offers.length >= LIMITS.offers}
                onClick={() =>
                  offers.update({
                    offers: [
                      ...offers.value.offers,
                      { title: "", details: "", expires: null },
                    ],
                  })
                }
                icon={<Plus className="size-4" aria-hidden="true" />}
              >
                Add an offer
              </Button>
            }
          />
          <CardBody className="space-y-4">
            {offers.value.offers.length ? (
              offers.value.offers.map((offer, index) => {
                const ended = Boolean(offer.expires && offer.expires < today);
                const err = (field: keyof Offer) =>
                  offers.fieldError(`offers.${index}.${field}`);
                return (
                  <fieldset
                    key={index}
                    className="space-y-4 rounded-(--radius-control) border border-line p-4"
                  >
                    <legend className="sr-only">{`Offer ${index + 1}`}</legend>
                    <div className="flex items-center justify-between gap-3">
                      <p className="flex items-center gap-2 text-sm font-semibold text-ink">
                        {`Offer ${index + 1}`}
                        {ended ? (
                          <Badge tone="neutral">Ended, not used in ads</Badge>
                        ) : (
                          <Badge tone="ok">Active</Badge>
                        )}
                      </p>
                      <Button
                        variant="ghost"
                        className="size-11 px-0 hover:text-danger"
                        aria-label={`Remove offer ${index + 1}`}
                        onClick={() =>
                          offers.update({
                            offers: offers.value.offers.filter(
                              (_, i) => i !== index,
                            ),
                          })
                        }
                      >
                        <Trash2 className="size-[18px]" aria-hidden="true" />
                      </Button>
                    </div>
                    <Field
                      label="Offer"
                      htmlFor={`offer-${index}-title`}
                      error={err("title")}
                      hint="Exactly what the customer gets, in a few words."
                    >
                      <Input
                        id={`offer-${index}-title`}
                        value={offer.title}
                        maxLength={LIMITS.offerTitle}
                        onChange={(e) =>
                          setOffer(index, { title: e.target.value })
                        }
                        invalid={Boolean(err("title"))}
                      />
                    </Field>
                    <Field
                      label="Details"
                      htmlFor={`offer-${index}-details`}
                      optional
                      error={err("details")}
                      hint="Conditions a customer needs to know, such as which jobs it covers."
                    >
                      <Textarea
                        id={`offer-${index}-details`}
                        rows={2}
                        value={offer.details}
                        maxLength={LIMITS.offerDetails}
                        onChange={(e) =>
                          setOffer(index, { details: e.target.value })
                        }
                        invalid={Boolean(err("details"))}
                      />
                    </Field>
                    <Field
                      label="Last day"
                      htmlFor={`offer-${index}-expires`}
                      optional
                      error={err("expires")}
                      hint="Leave empty if it has no end date."
                    >
                      <Input
                        id={`offer-${index}-expires`}
                        type="date"
                        className="sm:max-w-56"
                        value={offer.expires ?? ""}
                        onChange={(e) =>
                          setOffer(index, { expires: e.target.value || null })
                        }
                        invalid={Boolean(err("expires"))}
                      />
                    </Field>
                  </fieldset>
                );
              })
            ) : (
              <EmptyState
                icon={<Tag className="size-6" aria-hidden="true" />}
                title="No offers right now"
              >
                Running a real promotion? Add it here and your ads can mention
                it. Without one, ads never invent discounts.
              </EmptyState>
            )}
            {offers.fieldError("offers") ? (
              <p role="alert" className="text-sm font-medium text-danger">
                {offers.fieldError("offers")}
              </p>
            ) : null}
          </CardBody>
        </Card>

        <SaveBar
          dirty={dirty}
          pending={pending}
          error={error}
          onReset={() => {
            reviews.reset();
            offers.reset();
          }}
        />
      </form>

      {/* Outside the page form: the dialog has a form of its own, and forms cannot be nested. */}
      {editing !== null ? (
        <ReviewDialog
          key={dialogKey}
          open
          review={editing === "new" ? null : (list[editing] ?? null)}
          onClose={() => setEditing(null)}
          onDone={(review) => {
            reviews.update({
              reviews:
                editing === "new"
                  ? [...list, review]
                  : list.map((r, i) => (i === editing ? review : r)),
            });
            setEditing(null);
          }}
        />
      ) : null}
    </>
  );
}
