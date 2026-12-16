import type { Metadata } from "next";
import Link from "next/link";
import { legalInfo } from "@/server/env-legal";
import { ContactLine, LegalPage, LegalSection } from "../legal-page";

export const metadata: Metadata = {
  title: "Terms",
  description: "The terms for contractors who use TradeQuotes and for customers who request an estimate or book a visit through it.",
};

export default function TermsPage() {
  const { operatorName, supportEmail } = legalInfo();

  return (
    <LegalPage
      title="Terms"
      intro={
        <>
          <p>
            TradeQuotes helps contractors and trade businesses turn photos of their work into ads, answer quote requests with an online estimate, and take bookings for visits. This
            site is run by {operatorName} (&ldquo;we&rdquo;).
          </p>
          <p>
            By creating an account, or by requesting an estimate or booking a visit through a contractor&rsquo;s page, you agree to these terms. How information is handled is
            described in the <Link href="/privacy" className="font-semibold text-brand-strong underline underline-offset-4">Privacy Policy</Link>.
          </p>
        </>
      }
    >
      <LegalSection title="If you are a customer">
        <h3>An online estimate is not a binding offer</h3>
        <p>
          The estimate you receive is a price range worked out from your answers and from the contractor&rsquo;s price list. It is not a quote you can hold the contractor to, and it
          is not a contract. The contractor confirms the actual price after seeing the job, usually at a visit, and it can be higher or lower than the range.
        </p>
        <h3>Your agreement is with the contractor</h3>
        <p>
          The contractor sends you the estimate and does the work. Any agreement about the job, the price, the schedule or a warranty is between you and the contractor. We provide
          the software; we do not carry out the work, and we do not check or guarantee a contractor&rsquo;s licences, insurance or workmanship.
        </p>
        <h3>Bookings</h3>
        <p>
          Booking a visit reserves an arrival window with the contractor. You can move or cancel it from the link in your confirmation email. The contractor may also need to move
          or cancel, and will tell you if so.
        </p>
        <h3>What you send</h3>
        <p>Please give accurate details, and only send photos you are entitled to share.</p>
      </LegalSection>

      <LegalSection title="If you are a contractor">
        <h3>Your account</h3>
        <p>
          Give accurate information, keep your password to yourself, and tell us if you think someone else has used your account. You are responsible for what is done through it.
        </p>
        <h3>Your content</h3>
        <p>
          Your photos, business details, prices and reviews stay yours. You confirm that you have the right to use them, and you allow us to store, resize and publish them as
          needed to run the service for you. Reviews must be real and quoted as the customer wrote them.
        </p>
        <h3>Your ads</h3>
        <p>
          Ads are built from what you provide. You are responsible for checking them and for making sure every claim in them is true for your business: licences, insurance, offers,
          prices and guarantees included. You are also responsible for following the advertising and licensing rules where you work and the rules of each social platform. By
          connecting a social account you authorise posts to be published to it for you.
        </p>
        <h3>Your prices and estimates</h3>
        <p>
          Estimates are calculated from your price list, so keeping it accurate is up to you. You are the sender of the estimate, booking and follow-up emails your customers
          receive. Your business mailing address appears in them, and a customer who unsubscribes must not be sent further follow-ups.
        </p>
        <h3>Your customers&rsquo; information</h3>
        <p>
          Use the details customers send only to deal with their request, keep them confidential, and follow the privacy and marketing laws that apply to you. Photos a customer
          sends you must not be used in advertising.
        </p>
      </LegalSection>

      <LegalSection title="AI-assisted content">
        <p>
          AI helps write ad text, read websites and photos, and prepare estimates. It can make mistakes. Estimate totals are calculated by the app from the contractor&rsquo;s
          price list; where the AI suggests a range for work that is not on the list, the estimate waits for the contractor&rsquo;s review. Contractors can review estimates and
          ads before they go out and are responsible for what is sent in their name.
        </p>
      </LegalSection>

      <LegalSection title="Fair use">
        <p>Do not use the service to:</p>
        <ul>
          <li>publish anything false, misleading, unlawful or that infringes someone else&rsquo;s rights;</li>
          <li>send requests or messages that are spam, automated or not genuine;</li>
          <li>get at information that is not yours, or interfere with how the service runs.</li>
        </ul>
        <p>We may suspend or close an account that does any of these.</p>
      </LegalSection>

      <LegalSection title="The service">
        <p>
          We work to keep the service running and correct, but it is provided as it is, without a promise that it will always be available or free of errors. Features may change.
          Publishing depends on social platforms and other companies whose services we do not control.
        </p>
        <p>
          To the extent the law allows, we are not liable for lost profits, lost business or other indirect losses arising from use of the service. Nothing in these terms limits
          rights you have by law that cannot be limited.
        </p>
      </LegalSection>

      <LegalSection title="Ending and changes">
        <p>
          You can stop using the service at any time, and contractors can ask us to close their account. When these terms change, the date at the top changes with them.
        </p>
      </LegalSection>

      <LegalSection title="Contact">
        <ContactLine supportEmail={supportEmail} />
      </LegalSection>
    </LegalPage>
  );
}
