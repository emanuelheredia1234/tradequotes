import "server-only";
import { normalizeHex } from "@/lib/color";
import { formatAddress } from "@/lib/format";
import { licenseLine } from "../businesses/service";
import type { Business } from "../db/schema";
import type { EmailBusiness } from "./types";

/**
 * How a business presents itself in email. `logoUrl` must be absolute and
 * point at a PNG or JPEG: Gmail and Outlook do not draw SVG, and Outlook does
 * not draw WebP.
 */
export function emailBusiness(business: Business, logoUrl: string | null): EmailBusiness {
  const { colors } = business.brand;
  return {
    name: business.name,
    ownerName: business.profile.ownerName.trim(),
    phone: business.phone?.trim() || null,
    replyTo: business.email?.trim() || null,
    // Trimmed part by part: a stray space typed into one field must not leave " , Denver" in the footer.
    postalAddress: formatAddress({
      addressLine: business.addressLine?.trim(),
      city: business.city?.trim(),
      region: business.region?.trim(),
      postalCode: business.postalCode?.trim(),
    }),
    // Already in the form the contractor may advertise it ("Lic. #12345", "CA Lic. #987654").
    licenseNumber: licenseLine(business),
    logoUrl,
    colors: { primary: normalizeHex(colors.primary, "#16324f"), accent: normalizeHex(colors.accent, "#f97316"), ink: normalizeHex(colors.ink, "#0b1220") },
  };
}
