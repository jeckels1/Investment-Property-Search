# Refreshing the dashboard data

The dashboard is refreshed four times a day (6 AM, 12 PM, 6 PM and 12 AM Eastern) by a
scheduled Claude session. This file is the procedure that session follows. It can also be
run by hand whenever a fresh pull is wanted.

## Rules

- Never commit MLS data in plain text. Only `data/listings.enc.json` (encrypted) is committed.
  Keep working files in `/tmp` or in the git-ignored `data/raw/` folder.
- The password comes from the person running the refresh (the scheduled task supplies it).
  Never write it into a file in this repo.
- Only change `data/listings.enc.json` during a refresh. Code changes go through a pull request.

## Steps

1. **Get last run's data** so unchanged listings keep their ARV and photos:
   `DASHBOARD_PASSWORD=... python3 scripts/build_data.py decrypt /tmp/prev.json`

2. **Search Flexmls** following the `investment-property-search` skill:
   - Call `SemanticSearchListingMetadata` first (residential is `["A"]`, active is `["Active"]`, sold is `["Closed"]` in this MLS).
   - For each county in Dorchester, Charleston, Berkeley, run one `ListingsListingSearch` per keyword with a flat filter, for example
     `CountyOrParish Eq 'Dorchester' And BedsTotal Ge 3 And BathsTotal Ge 2 And ListPrice Lt 500000 And PublicRemarks Eq contains('as-is')`.
     Keywords: `as-is`, `investor`, `fixer`, `TLC`, `handyman`, `rehab`, `repairs`, `renovation`, `cash`, `needs work`.
     `_select`: `ListingKey,ListingId,UnparsedAddress,ListPrice,BedsTotal,BathsTotal,BuildingAreaTotal,YearBuilt,LotSizeAcres,DaysOnMarket,PropertySubType,Latitude,Longitude,PublicRemarks`, `_limit` 25, `_orderby` `+ListPrice`.
   - Richland County has very few listings in this MLS: pull all active 3+ bed / 2+ bath under $500k with no keyword and read them.

3. **Screen** each hit from its remarks, as the skill describes. Drop move-in-ready homes, condos,
   townhomes, fractional ownership, manufactured homes, land/teardown plays, newer homes sold as-is
   for administrative reasons, and $1 auction placeholders. List short sales and the other skips
   in `skipped`. Set `scope` to `light`, `medium` or `heavy` from what the remarks describe, and
   write a one or two sentence `notes` from the remarks. Add `flags` for things like
   `Auction`, `Cash only`, `Tenant in place`, `Seller financing`.

4. **Carry over or fetch extras.**
   - If a listing was in `/tmp/prev.json` with the same price and sq ft, copy its `valuation`
     and `photos` and skip steps 4b and 4c for it.
   - **4b. Comps** for new listings: `ListingsListingSearch` with status `["Closed"]`,
     `Location Eq radius('<ListingKey>',1.0) And CloseDate Ge months(-6) And BedsTotal Ge 3 And BuildingAreaTotal Bt <0.75 x sqft>,<1.25 x sqft> And PropertySubType Eq 'Single Family Detached'`,
     `_orderby -ClosePrice`, `_limit 5`, `_select ClosePrice,BuildingAreaTotal`.
     If fewer than 3 come back, widen to 3 mi and 12 months (rural St. George, Hollywood). Store as
     `"comps": {"radius_mi": <r>, "sales": [[price, sqft], ...]}`.
   - **4c. Photos** for new listings: `ListingsListPhotos` with the ListingKey. Keep up to 8 photo
     `Id`s, primary photo first.

5. **Write `/tmp/input.json`** in this shape:
   ```json
   {
     "generated_at": "<UTC ISO time>",
     "criteria": {"counties": ["Dorchester","Charleston","Berkeley","Richland"], "min_beds": 3, "min_baths": 2, "max_price": 500000,
                  "keywords": ["as-is","investor","fixer","TLC","handyman","rehab","repairs","renovation","cash","needs work"]},
     "listings": [{"mls": "", "key": "", "address": "", "city": "", "county": "", "price": 0, "beds": 0, "baths": 0, "sqft": 0,
                   "year": 0, "dom": 0, "lot": 0, "lat": 0, "lng": 0, "scope": "medium", "keywords": [], "notes": "",
                   "flags": [], "photos": [], "comps": null, "valuation": null}],
     "skipped": ["..."],
     "notes": ["..."]
   }
   ```
   Leave out `valuation` for listings with new `comps`; the build script computes it.

6. **Build and publish:**
   ```
   DASHBOARD_PASSWORD=... python3 scripts/build_data.py build /tmp/input.json
   git add data/listings.enc.json
   git commit -m "Refresh listings <date time ET>"
   git push origin main
   ```

7. **Report** in one or two lines: how many listings, how many new since last run, and any new
   listing that is under max offer at the 70% rule with the default rehab rates
   (light $25, medium $45, heavy $70 per sq ft).
