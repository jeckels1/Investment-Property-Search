# Investment Property Dashboard

A private dashboard of fix-and-flip and BRRRR candidates from Flexmls (Dorchester, Charleston,
Berkeley and Richland counties, SC), hosted on GitHub Pages.

- **Password protected.** The listing data is encrypted (`data/listings.enc.json`) and only
  decrypts in the browser with the dashboard password, so nothing readable is published.
- **What it shows:** top picks, every candidate as cards, a sortable table and a map, with
  photos, ARV from sold comps, rehab cost, and max offer at the 70% rule (all adjustable under
  *Assumptions*).
- **Your pipeline:** mark each property Watching, Offered or Passed and keep notes. These are saved
  in your browser; use *Assumptions > Copy my statuses* to move them to another device.
- **Refresh:** a scheduled Claude session re-runs the search at 6 AM, 12 PM, 6 PM and 12 AM
  Eastern. See [REFRESH.md](REFRESH.md).

## Files

| Path | What it is |
|---|---|
| `index.html`, `assets/` | The dashboard page (plain HTML, CSS and JavaScript, no build step) |
| `data/listings.enc.json` | Encrypted listing data |
| `scripts/build_data.py` | Computes ARV and encrypts the data (`build`), or decrypts it (`decrypt`) |
| `REFRESH.md` | Step-by-step refresh procedure |

## Turning on GitHub Pages

Settings > Pages > Build and deployment > Source: *Deploy from a branch*, Branch: `main`, folder `/ (root)`.
