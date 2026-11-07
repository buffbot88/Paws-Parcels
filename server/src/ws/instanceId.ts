/**
 * Dungeon instance zone ids (design/phase6-plan.md §3.1).
 *
 * A run is addressed as `<template>#run-<id>`, e.g. `zone-den-of-the-great-boar#run-17`.
 * The suffix makes each run its own key in `ZoneStore` and `MonsterStore`, so no
 * store needs an instance concept of its own. Pure string helpers — no I/O.
 */
const SEPARATOR = "#run-";

export interface ParsedZoneId {
  /** The authored zone the instance copies (or the zone itself for a shared zone). */
  templateId: string;
  /** null for a shared-world zone; the run id for a dungeon instance. */
  runId: number | null;
}

/** Parse a zone id, or null when the instance suffix is malformed. */
export function parseInstanceId(zoneId: string): ParsedZoneId | null {
  if (typeof zoneId !== "string" || zoneId === "") return null;
  const at = zoneId.indexOf(SEPARATOR);
  if (at < 0) return { templateId: zoneId, runId: null };
  const templateId = zoneId.slice(0, at);
  const runPart = zoneId.slice(at + SEPARATOR.length);
  // Positive integers only: a leading zero or a sign would let two ids address
  // the same run, and `Number()` would silently accept both.
  if (templateId === "" || !/^[1-9][0-9]{0,15}$/.test(runPart)) return null;
  return { templateId, runId: Number(runPart) };
}

export function formatInstanceId(templateId: string, runId: number): string {
  return `${templateId}${SEPARATOR}${runId}`;
}
