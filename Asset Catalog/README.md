# Legacy Asset Catalog

> The deployed output under `deploy/asset-catalog/` is generated. Edit these source templates or the metadata under `design/assets/`, then run `npm run assets:catalog`; do not hand-edit generated deployment files.

This catalog and the compact `/BrowseAssets` site are retired legacy review material, retained for reference only. Do not publish either catalog as part of the game site. Alpha's separate Apache alias for `/BrowseAssets` was still active when inspected on 2026-12-05 and must be retired through a reviewed host change.

This folder contains the local visual review website for the ignored art archive.

## Open it

The old templates and metadata are retained for reference. They load tracked metadata from `design/assets/asset-inventory.json` and resolve image previews from the local archive at `reference/assets/`. The source art is intentionally not copied into this folder. The game server no longer serves the old catalog paths.

## Review workflow

- Use category buttons to narrow the archive.
- Search paths and filenames instead of guessing from memory.
- Filter `Needs classification` to inspect the 18 unnamed Clover Village decor assets.
- Filter `Not yet cataloged` to inspect the Happy Valley NPC and Void Desert monster packs.
- Open any card for a larger preview and metadata.
- Save suggested classifications and notes locally in browser storage.
- Use **Export review notes** to download `asset-review-notes.json` for a later catalog update.

The review controls are advisory only. They do not modify source assets, runtime imports, map data, or tracked catalogs.
