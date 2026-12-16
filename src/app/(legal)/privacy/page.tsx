import type { Metadata } from "next";
import Link from "next/link";
import { legalInfo } from "@/server/env-legal";
import { ContactLine, LegalPage, LegalSection } from "../legal-page";

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: "What information TradeQuotes collects from contractors and from customers who ask for a quote, who uses it, and why.",
};

export default function PrivacyPage() {
  const { operatorName, supportEmail } = legalInfo();

  return (
    <LegalPage
      title="Privacy Policy"
      intro={
        <>
          <p>
            TradeQuotes is software that contractors and trade businesses use to advertise their work, answer quote requests and book visits. This policy explains in plain language
            what information passes through this site, who uses it, and why.
          </p>
          <p>
            This site is run by {operatorName} (&ldquo;we&rdquo;). Two kinds of people use it: <strong className="font-semibold text-ink">contractors</strong>, who have an
            account, and <strong className="font-semibold text-ink">customers</strong>, who ask a contractor for a quote. The sections below cover each.
          </p>
        </>
      }
    >
      <LegalSection title="The short version">
        <ul>
          <li>A customer&rsquo;s details and photos are used only to prepare and deliver their estimate and booking for the contractor they contacted.</li>
          <li>The contractor is the sender of estimate emails. Replies go to the contractor.</li>
          <li>We do not sell personal information, and we do not share it for anyone else&rsquo;s advertising.</li>
          <li>Photos sent by customers are never used in ads. Location data stored inside uploaded photos is removed.</li>
          <li>Every follow-up email has an unsubscribe link. Customers are not sent text messages.</li>
          <li>AI is used to help prepare estimates and ad text. Estimates are calculated from the contractor&rsquo;s own price list.</li>
        </ul>
      </LegalSection>

      <LegalSection title="If you are a customer asking for a quote">
        <h3>What you give us</h3>
        <p>
          When you fill in a contractor&rsquo;s quote request page you give your name, your email address, the area or address of the job, your answers to the questions about the
          job, and anything you write in the description. A phone number and photos are included when you choose to add them or the contractor asks for them. If you book a visit,
          the time you pick and any note you leave are stored with your request.
        </p>
        <h3>Who receives it</h3>
        <p>
          The contractor whose quote page you used, and nobody else. Your request is not offered to other contractors. The contractor decides how to handle your job; we handle
          your information on their behalf so the estimate and booking can happen.
        </p>
        <h3>What it is used for</h3>
        <ul>
          <li>Preparing your estimate and sending it to you by email.</li>
          <li>Letting you book, move or cancel a visit, and sending the confirmation and reminders for it.</li>
          <li>Letting the contractor follow up with you about that request.</li>
        </ul>
        <p>It is not used for anything else. Your photos are private to that contractor and that request, and they are never used in advertising.</p>
        <h3>Emails you receive</h3>
        <p>
          The estimate and any follow-ups are sent in the contractor&rsquo;s name, and your replies go to the contractor. Follow-up emails include an unsubscribe link; using it
          stops further follow-ups from that contractor. Messages about an appointment you booked (confirmation, changes, reminders) are part of the booking itself and are still
          sent. You will not receive text messages from this site.
        </p>
        <h3>Your private links</h3>
        <p>
          Your estimate and booking pages open from a private link in your email, so you never need an account or a password. Anyone who has the link can open the page, so share
          it only with people you want to see it.
        </p>
        <h3>Technical information</h3>
        <p>
          We record which ad or link brought you to the quote page, so the contractor can see which of their posts produced the request. To block spam, we keep a scrambled
          fingerprint of the network address a request came from, rather than the address itself.
        </p>
      </LegalSection>

      <LegalSection title="If you are a contractor">
        <h3>Your account</h3>
        <p>
          Your name, your email address and a password. The password is stored only as a salted one-way hash, so nobody, including us, can read it. One cookie keeps you signed
          in; it is essential to the service, holds no personal details, and expires after 30 days without use.
        </p>
        <h3>Your business</h3>
        <p>
          What you enter or upload: business name, website, phone, mailing address, logo and colours, service area, price list, working hours, photos of your work, offers, and
          reviews you provide. When you give a website address we read its public pages to fill in your profile.
        </p>
        <h3>Your social accounts</h3>
        <p>
          Ads are published through a publishing service to the social accounts you connect. We store which accounts are connected and what happened to each post. We do not
          receive or store the passwords of your social accounts.
        </p>
        <h3>Emails you receive</h3>
        <p>Notices about new quote requests and bookings, appointment reminders, and account emails such as a password reset link.</p>
        <h3>Your customers&rsquo; information</h3>
        <p>
          The requests you receive belong to your business relationship with those customers. You are the sender of the emails they get, and you are responsible for using their
          details only for their request and in line with the law where you work.
        </p>
      </LegalSection>

      <LegalSection title="How AI is used">
        <p>
          TradeQuotes uses an AI model to help read a contractor&rsquo;s website and photos, to write ad text, and to help prepare estimates, for example by matching a
          customer&rsquo;s description to the right items on the price list and writing the summary. To do that, the relevant text and photos, including photos a customer attaches
          to a quote request, are sent to the AI provider for processing.
        </p>
        <p>
          The totals are calculated by the app from the contractor&rsquo;s own price list. If a request includes work that is not on the price list, the AI may suggest a range
          for it, and that estimate is held for the contractor to review before it is sent. A contractor can also require that every estimate is reviewed by a person first. When
          the AI is unavailable the app falls back to built-in rules.
        </p>
      </LegalSection>

      <LegalSection title="Companies that help run the service">
        <p>Information is passed to other companies only so they can provide their part of the service:</p>
        <ul>
          <li>hosting, database and file storage;</li>
          <li>email delivery, to send estimates, booking messages and account emails;</li>
          <li>an AI provider, as described above;</li>
          <li>a social publishing service, which receives contractors&rsquo; ads and captions, never customers&rsquo; details.</li>
        </ul>
        <p>We do not sell personal information and we do not give it to anyone for their own marketing.</p>
      </LegalSection>

      <LegalSection title="How long information is kept">
        <p>
          Quote requests, estimates and bookings are kept while the contractor&rsquo;s account is open, so the contractor has a record of the job, or until deletion is requested.
          Password reset links expire after 60 minutes and can be used once.
        </p>
      </LegalSection>

      <LegalSection title="Your choices">
        <ul>
          <li>
            <strong>Customers:</strong> to see, correct or delete what you sent, ask the contractor you contacted, or contact us and we will pass the request to them. You can stop
            follow-up emails at any time with the unsubscribe link.
          </li>
          <li>
            <strong>Contractors:</strong> you can change your details in the app at any time. To close your account and delete its data, contact us.
          </li>
        </ul>
        <p>Depending on where you live, the law may give you further rights over your personal information. We will honour them.</p>
      </LegalSection>

      <LegalSection title="Security">
        <p>
          Passwords are hashed, private links are long random values that cannot be guessed, and each contractor can see only their own customers. No system is perfectly secure,
          so please use a password you do not use elsewhere.
        </p>
      </LegalSection>

      <LegalSection title="Children">
        <p>This service is for businesses and adult customers. It is not directed to children, and we do not knowingly collect their information.</p>
      </LegalSection>

      <LegalSection title="Changes and contact">
        <p>
          When this policy changes, the date at the top changes with it. See also the <Link href="/terms">Terms</Link>.
        </p>
        <p>Questions or requests about your information:</p>
        <ContactLine supportEmail={supportEmail} />
      </LegalSection>
    </LegalPage>
  );
}
