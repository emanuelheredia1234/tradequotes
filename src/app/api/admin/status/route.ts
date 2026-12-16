import { adminRoute } from "@/server/http/route";
import { systemStatus } from "@/server/admin/status";

export const dynamic = "force-dynamic";

/** System status for the person running this installation. */
export const GET = adminRoute({ limit: { name: "admin-read", limit: 60, windowMs: 60_000 } }, async () => systemStatus());
