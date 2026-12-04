/**
 * Server-side launch gate. Happy Valley and the Den stay closed until a
 * release opens them; a modified client must not walk in by sending join_zone.
 */
import { LAUNCH_ZONE_IDS } from "../../../src/game/Maps.ts";
import { parseInstanceId } from "./instanceId.ts";

/** True only for a shared launch zone. Run instances stay closed with the Den. */
export function isZoneOpenAtLaunch(zoneId: string): boolean {
  const parsed = parseInstanceId(zoneId);
  if (parsed === null || parsed.runId !== null) return false;
  return (LAUNCH_ZONE_IDS as readonly string[]).includes(parsed.templateId);
}
