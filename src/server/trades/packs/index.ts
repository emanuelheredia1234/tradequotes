import applianceRepair from "./appliance-repair.json";
import carpetCleaning from "./carpet-cleaning.json";
import concreteMasonry from "./concrete-masonry.json";
import decksPatios from "./decks-patios.json";
import drywall from "./drywall.json";
import electrical from "./electrical.json";
import fencing from "./fencing.json";
import flooring from "./flooring.json";
import garageDoors from "./garage-doors.json";
import general from "./general.json";
import handyman from "./handyman.json";
import houseCleaning from "./house-cleaning.json";
import hvac from "./hvac.json";
import junkRemoval from "./junk-removal.json";
import kitchenBathRemodeling from "./kitchen-bath-remodeling.json";
import landscapingLawnCare from "./landscaping-lawn-care.json";
import painting from "./painting.json";
import pestControl from "./pest-control.json";
import plumbing from "./plumbing.json";
import poolService from "./pool-service.json";
import pressureWashing from "./pressure-washing.json";
import roofing from "./roofing.json";
import sidingGutters from "./siding-gutters.json";
import treeService from "./tree-service.json";
import windowsDoors from "./windows-doors.json";

/** Raw pack files by id. Validated when first used (see ../index.ts). */
export const RAW_PACKS: Record<string, unknown> = {
  "appliance-repair": applianceRepair,
  "carpet-cleaning": carpetCleaning,
  "concrete-masonry": concreteMasonry,
  "decks-patios": decksPatios,
  drywall: drywall,
  electrical: electrical,
  fencing: fencing,
  flooring: flooring,
  "garage-doors": garageDoors,
  general: general,
  handyman: handyman,
  "house-cleaning": houseCleaning,
  hvac: hvac,
  "junk-removal": junkRemoval,
  "kitchen-bath-remodeling": kitchenBathRemodeling,
  "landscaping-lawn-care": landscapingLawnCare,
  painting: painting,
  "pest-control": pestControl,
  plumbing: plumbing,
  "pool-service": poolService,
  "pressure-washing": pressureWashing,
  roofing: roofing,
  "siding-gutters": sidingGutters,
  "tree-service": treeService,
  "windows-doors": windowsDoors,
};
