# Hub shelf + village shop browse (2026-12-06)

Browse-only cosmetics surfaces. Purchases remain closed.

## Hub (AshatHub Alpha)

- Commit `74b5ab2` — member tab label **ACoins**; `PawsCosmeticsShelf` above purchase history.
- Prices shown; **Coming soon** badges; no checkout controls.
- `npm run build` succeeded on Alpha after commit. Branch still ahead of origin (unpushed Hub commits).

## Paws

- `src/ui/CosmeticShopPanel.ts` — HudModal shelf from `cosmetic-products.json`.
- Village NPC **Shop** menu opens the panel (was a stub line).
- Test: `tests/ui/cosmetic-shop-panel.test.ts`.
