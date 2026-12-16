import { describe, expect, it } from "vitest";
import type { PublicService } from "@/lib/api";
import { emptyDraft } from "@/components/public/quote/draft";
import { stepOfField, toSubmission, validateStep } from "@/components/public/quote/rules";

const service: PublicService = {
  key: "vanity",
  name: "Bathroom Vanity Replacement",
  description: "",
  urgent: false,
  questions: [
    { key: "count", label: "How many vanities?", type: "number", min: 1, max: 4, required: true },
    { key: "size", label: "What size?", type: "select", required: true, options: [{ value: "single", label: "Single" }] },
    { key: "haul", label: "Haul away the old one?", type: "boolean" },
  ],
};

const draft = (patch: Partial<ReturnType<typeof emptyDraft>> = {}) => ({ ...emptyDraft(), serviceKey: "vanity", ...patch });
const opts = { requirePhone: false };

describe("validateStep", () => {
  it("asks for whole numbers within the question's range", () => {
    expect(validateStep(1, draft({ answers: { count: "1.5", size: "single" } }), service, opts)["answers.count"]).toBe("Enter a whole number.");
    expect(validateStep(1, draft({ answers: { count: "9", size: "single" } }), service, opts)["answers.count"]).toBe("Enter a number from 1 to 4.");
    expect(validateStep(1, draft({ answers: { count: "0", size: "single" } }), service, opts)["answers.count"]).toBe("Enter a number greater than zero.");
    expect(validateStep(1, draft({ answers: { count: "2", size: "single" } }), service, opts)).toEqual({});
  });

  it("requires required questions but not optional ones", () => {
    const errors = validateStep(1, draft({ answers: { count: "2" } }), service, opts);
    expect(Object.keys(errors)).toEqual(["answers.size"]);
  });

  it("checks ZIP, and a description only for a job in the customer's own words", () => {
    expect(validateStep(2, draft({ postalCode: "123" }), service, opts)).toHaveProperty("postalCode");
    expect(validateStep(2, draft({ postalCode: "43215" }), service, opts)).toEqual({});
    expect(validateStep(2, draft({ postalCode: "43215", other: true, serviceKey: null }), null, opts)).toHaveProperty("description");
  });

  it("checks contact details, with the phone optional unless the business requires it", () => {
    const contact = { name: "Dana", email: "dana@example.com" };
    expect(validateStep(3, draft(contact), service, opts)).toEqual({});
    expect(validateStep(3, draft({ ...contact, phone: "12" }), service, opts)).toHaveProperty("phone");
    expect(validateStep(3, draft(contact), service, { requirePhone: true })).toHaveProperty("phone");
    expect(validateStep(3, draft({ name: "D", email: "a@b.c" }), service, opts)).toMatchObject({ name: expect.any(String), email: expect.any(String) });
  });
});

describe("stepOfField", () => {
  it("sends a server error back to the step that asks for the field", () => {
    expect(stepOfField("answers.count")).toBe(1);
    expect(stepOfField("photoIds")).toBe(2);
    expect(stepOfField("email")).toBe(3);
  });
});

describe("toSubmission", () => {
  it("sends typed answers, the server's consent sentence and no empty phone", () => {
    const body = toSubmission(draft({ answers: { count: "1,2", size: "single", haul: "yes" }, postalCode: "43215", name: " Dana ", email: "dana@example.com" }), service, {
      slug: "acme",
      consentText: "By tapping…",
      src: null,
      utm: {},
      photoIds: [],
      visitorId: "visitor-12345678",
      referrer: "",
      honeypot: "",
    });
    expect(body.answers).toEqual({ count: 12, size: "single", haul: true });
    expect(body.name).toBe("Dana");
    expect(body).not.toHaveProperty("phone");
    expect(body).not.toHaveProperty("utm");
  });
});
