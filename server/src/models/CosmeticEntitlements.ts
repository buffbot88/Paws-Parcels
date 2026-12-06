import { getDb } from "../db/connection.ts";
import {
  COSMETIC_SLOTS,
  getProductForCosmeticKey,
  slotForCatalogCosmetic,
  type CosmeticSlot,
} from "./CosmeticCatalog.ts";

export { COSMETIC_SLOTS, type CosmeticSlot };

/** Display name from the sellable catalog, falling back to the item key. */
export function cosmeticDisplayName(cosmeticKey: string): string {
  return getProductForCosmeticKey(cosmeticKey)?.name ?? cosmeticKey;
}

type SqlRow = Record<string, unknown>;

export type CosmeticGrantSource = "admin" | "free" | "dev" | "hub_purchase";

export type GrantCosmeticResult =
  | { ok: true; entitlement: EntitlementSnapshot; created: boolean }
  | { ok: false; reason: "UNKNOWN_COSMETIC" | "REVOKED" | "PAID_UNAVAILABLE" | "IDEMPOTENCY_CONFLICT" };

export type EquipCosmeticResult =
  | { ok: true; loadout: LoadoutSnapshot; entitlements: EntitlementSnapshot[] }
  | {
      ok: false;
      reason:
        | "CHARACTER_NOT_FOUND"
        | "UNKNOWN_COSMETIC"
        | "NOT_OWNED"
        | "REVOKED"
        | "INVALID_SLOT"
        | "SLOT_MISMATCH";
    };

export type UnequipCosmeticResult =
  | { ok: true; loadout: LoadoutSnapshot; entitlements: EntitlementSnapshot[] }
  | { ok: false; reason: "CHARACTER_NOT_FOUND" | "INVALID_SLOT" | "NOT_EQUIPPED" };

export interface EntitlementSnapshot {
  cosmeticKey: string;
  slot: CosmeticSlot;
  source: CosmeticGrantSource;
  hubTxnId: string | null;
  grantedAt: string;
  revokedAt: string | null;
}

export interface LoadoutSnapshot {
  characterId: number;
  slots: Partial<Record<CosmeticSlot, string>>;
}

export function isKnownCosmetic(cosmeticKey: string): boolean {
  return slotForCatalogCosmetic(cosmeticKey) !== null;
}

export function slotForCosmetic(cosmeticKey: string): CosmeticSlot | null {
  return slotForCatalogCosmetic(cosmeticKey);
}

/** Active (non-revoked) entitlements for an account. */
export function listAccountEntitlements(accountId: number): EntitlementSnapshot[] {
  const rows = getDb()
    .prepare(
      `SELECT cosmetic_key, source, hub_txn_id, granted_at, revoked_at
         FROM account_cosmetic_entitlements
        WHERE account_id = ? AND revoked_at IS NULL
        ORDER BY granted_at ASC, id ASC`,
    )
    .all(accountId) as SqlRow[];
  return rows
    .map((row) => rowToEntitlement(row))
    .filter((row): row is EntitlementSnapshot => row !== null);
}

/** Character loadout; empty slots omitted. */
export function getCharacterLoadout(characterId: number): LoadoutSnapshot {
  const rows = getDb()
    .prepare(
      `SELECT slot, cosmetic_key FROM character_cosmetic_loadout
        WHERE character_id = ? ORDER BY slot ASC`,
    )
    .all(characterId) as SqlRow[];
  const slots: Partial<Record<CosmeticSlot, string>> = {};
  for (const row of rows) {
    const slot = String(row.slot ?? "");
    const key = String(row.cosmetic_key ?? "");
    if ((COSMETIC_SLOTS as readonly string[]).includes(slot) && isKnownCosmetic(key)) {
      slots[slot as CosmeticSlot] = key;
    }
  }
  return { characterId, slots };
}

/**
 * Grant a cosmetic to an account. Paid Hub purchases are rejected until a
 * Hub debit API exists; use admin/free/dev sources only.
 */
export function grantCosmeticEntitlement(params: {
  accountId: number;
  cosmeticKey: string;
  source: CosmeticGrantSource;
  hubTxnId?: string | null;
  idempotencyKey?: string | null;
}): GrantCosmeticResult {
  if (params.source === "hub_purchase") {
    return { ok: false, reason: "PAID_UNAVAILABLE" };
  }
  const slot = slotForCosmetic(params.cosmeticKey);
  if (slot === null) return { ok: false, reason: "UNKNOWN_COSMETIC" };

  const db = getDb();
  const existing = db
    .prepare(
      `SELECT id, cosmetic_key, source, hub_txn_id, granted_at, revoked_at, idempotency_key
         FROM account_cosmetic_entitlements
        WHERE account_id = ? AND cosmetic_key = ?
        LIMIT 1`,
    )
    .get(params.accountId, params.cosmeticKey) as SqlRow | undefined;

  if (existing !== undefined) {
    if (existing.revoked_at !== null && existing.revoked_at !== undefined) {
      return { ok: false, reason: "REVOKED" };
    }
    const snap = rowToEntitlement(existing);
    if (snap === null) return { ok: false, reason: "UNKNOWN_COSMETIC" };
    return { ok: true, entitlement: snap, created: false };
  }

  if (params.idempotencyKey) {
    const prior = db
      .prepare(
        `SELECT cosmetic_key FROM account_cosmetic_entitlements
          WHERE account_id = ? AND idempotency_key = ? LIMIT 1`,
      )
      .get(params.accountId, params.idempotencyKey) as SqlRow | undefined;
    if (prior !== undefined && String(prior.cosmetic_key) !== params.cosmeticKey) {
      return { ok: false, reason: "IDEMPOTENCY_CONFLICT" };
    }
  }

  db.prepare(
    `INSERT INTO account_cosmetic_entitlements
      (account_id, cosmetic_key, source, hub_txn_id, idempotency_key)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(
    params.accountId,
    params.cosmeticKey,
    params.source,
    params.hubTxnId ?? null,
    params.idempotencyKey ?? null,
  );

  const created = db
    .prepare(
      `SELECT cosmetic_key, source, hub_txn_id, granted_at, revoked_at
         FROM account_cosmetic_entitlements
        WHERE account_id = ? AND cosmetic_key = ? LIMIT 1`,
    )
    .get(params.accountId, params.cosmeticKey) as SqlRow;
  const entitlement = rowToEntitlement(created);
  if (entitlement === null) return { ok: false, reason: "UNKNOWN_COSMETIC" };
  return { ok: true, entitlement, created: true };
}

/** Soft-revoke ownership and clear the cosmetic from every character loadout. */
export function revokeCosmeticEntitlement(
  accountId: number,
  cosmeticKey: string,
): boolean {
  const db = getDb();
  const updated = db
    .prepare(
      `UPDATE account_cosmetic_entitlements
          SET revoked_at = CURRENT_TIMESTAMP
        WHERE account_id = ? AND cosmetic_key = ? AND revoked_at IS NULL`,
    )
    .run(accountId, cosmeticKey);
  if (updated.changes === 0) return false;

  db.prepare(
    `DELETE FROM character_cosmetic_loadout
      WHERE cosmetic_key = ?
        AND character_id IN (SELECT id FROM characters WHERE account_id = ?)`,
  ).run(cosmeticKey, accountId);
  return true;
}

/** Equip an owned cosmetic onto the character's matching slot. */
export function equipCosmetic(
  characterId: number,
  cosmeticKey: string,
): EquipCosmeticResult {
  const ownership = characterAccount(characterId);
  if (ownership === null) return { ok: false, reason: "CHARACTER_NOT_FOUND" };

  const slot = slotForCosmetic(cosmeticKey);
  if (slot === null) return { ok: false, reason: "UNKNOWN_COSMETIC" };

  const entitlement = getDb()
    .prepare(
      `SELECT cosmetic_key, source, hub_txn_id, granted_at, revoked_at
         FROM account_cosmetic_entitlements
        WHERE account_id = ? AND cosmetic_key = ?
        LIMIT 1`,
    )
    .get(ownership.accountId, cosmeticKey) as SqlRow | undefined;
  if (entitlement === undefined) return { ok: false, reason: "NOT_OWNED" };
  if (entitlement.revoked_at !== null && entitlement.revoked_at !== undefined) {
    return { ok: false, reason: "REVOKED" };
  }

  getDb()
    .prepare(
      `INSERT INTO character_cosmetic_loadout (character_id, slot, cosmetic_key, updated_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(character_id, slot) DO UPDATE SET
         cosmetic_key = excluded.cosmetic_key,
         updated_at = CURRENT_TIMESTAMP`,
    )
    .run(characterId, slot, cosmeticKey);

  return {
    ok: true,
    loadout: getCharacterLoadout(characterId),
    entitlements: listAccountEntitlements(ownership.accountId),
  };
}

/** Clear one cosmetic slot on a character. */
export function unequipCosmetic(
  characterId: number,
  slot: string,
): UnequipCosmeticResult {
  if (!(COSMETIC_SLOTS as readonly string[]).includes(slot)) {
    return { ok: false, reason: "INVALID_SLOT" };
  }
  const ownership = characterAccount(characterId);
  if (ownership === null) return { ok: false, reason: "CHARACTER_NOT_FOUND" };

  const removed = getDb()
    .prepare(
      `DELETE FROM character_cosmetic_loadout WHERE character_id = ? AND slot = ?`,
    )
    .run(characterId, slot);
  if (removed.changes === 0) return { ok: false, reason: "NOT_EQUIPPED" };

  return {
    ok: true,
    loadout: getCharacterLoadout(characterId),
    entitlements: listAccountEntitlements(ownership.accountId),
  };
}

/**
 * Promote inventory cosmetic items into account entitlements so quest-earned
 * crowns/scarves/caps appear in the wardrobe without a separate migration.
 */
export function syncInventoryCosmeticsToEntitlements(characterId: number): void {
  const ownership = characterAccount(characterId);
  if (ownership === null) return;
  const rows = getDb()
    .prepare(
      `SELECT DISTINCT d.key AS item_key
         FROM inventory_items ii
         JOIN item_definitions d ON d.id = ii.item_definition_id
        WHERE ii.character_id = ? AND d.is_deleted = 0`,
    )
    .all(characterId) as SqlRow[];
  for (const row of rows) {
    const cosmeticKey = String(row.item_key ?? "");
    if (!isKnownCosmetic(cosmeticKey)) continue;
    grantCosmeticEntitlement({
      accountId: ownership.accountId,
      cosmeticKey,
      source: "free",
      idempotencyKey: `inv-sync:${ownership.accountId}:${cosmeticKey}`,
    });
  }
}

/** Combined cosmetics snapshot for a character session. */
export function getCosmeticsState(characterId: number): {
  entitlements: EntitlementSnapshot[];
  loadout: LoadoutSnapshot;
} | null {
  const ownership = characterAccount(characterId);
  if (ownership === null) return null;
  syncInventoryCosmeticsToEntitlements(characterId);
  return {
    entitlements: listAccountEntitlements(ownership.accountId),
    loadout: getCharacterLoadout(characterId),
  };
}

function characterAccount(
  characterId: number,
): { accountId: number } | null {
  const row = getDb()
    .prepare(`SELECT account_id FROM characters WHERE id = ? LIMIT 1`)
    .get(characterId) as SqlRow | undefined;
  if (row === undefined) return null;
  return { accountId: Number(row.account_id) };
}

function rowToEntitlement(row: SqlRow): EntitlementSnapshot | null {
  const cosmeticKey = String(row.cosmetic_key ?? "");
  const slot = slotForCosmetic(cosmeticKey);
  if (slot === null) return null;
  const source = String(row.source ?? "free") as CosmeticGrantSource;
  return {
    cosmeticKey,
    slot,
    source,
    hubTxnId:
      row.hub_txn_id === null || row.hub_txn_id === undefined
        ? null
        : String(row.hub_txn_id),
    grantedAt: String(row.granted_at ?? ""),
    revokedAt:
      row.revoked_at === null || row.revoked_at === undefined
        ? null
        : String(row.revoked_at),
  };
}
