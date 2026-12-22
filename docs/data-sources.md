# Data sources and licensing

Every catalogue record keeps: provider, provider record id, barcode and aliases, brand, name, category,
serving information, nutrients with units and per-nutrient quality flags, licence id, attribution text,
source URL, image URL and image licence, import time, import run, source update time, completeness and quality
flags (`no_nutrition_data`, `per_serving_only`, `energy_inconsistent`). Records are never merged because their
names look alike; duplicate candidates (same barcode across sources, or same normalised name + brand with
energy within 10 %) are listed for a moderator, who can link them (`duplicate_of`).

| Source | Use | Licence | In this repo |
| --- | --- | --- | --- |
| Open Food Facts | packaged foods, barcodes | data ODbL 1.0, images CC BY-SA 3.0 | test fixtures only |
| USDA FoodData Central | generic foods, detailed nutrients | public domain / CC0 | Foundation Foods 2026-04 (`seed/`) |
| Swiss Food Composition Database (FSVO) | Swiss generic foods | free use incl. commercial, with source acknowledgement | not bundled; import the workbook |
| Taiwan Food Nutrient Database (TFDA) | Taiwanese generic foods, cooked staples, local dishes | Open Government Data License 1.0 (Taiwan), with its attribution notice | six foods in a test fixture; import the CSV |
| Your own food tables (CSV) | regional foods, a national table, a canteen menu | whatever licence the table has: only import what you may share with your users | none; `npm run import:csv` |
| NIH Dietary Supplement Label Database | supplement labels | US government work, public domain | 14 labels (`seed/dsld/`) |
| Community contributions | missing products | stored on your server | none |

## Open Food Facts

- **Live**: barcode lookups (after the local catalogue misses) and explicit "Search Open Food Facts".
  Requests send `OFF_USER_AGENT` (set a contact address), stay below 15 product reads and 10 searches per
  minute (Open Food Facts' limits per address; enforced client side, `OFF_READS_PER_MINUTE` and
  `OFF_SEARCHES_PER_MINUTE`). With `OFF_USER` and `OFF_PASSWORD` set, requests carry that account's session;
  reads work without one, time out after `OFF_TIMEOUT_MS`, and misses are cached for 10 minutes.
  Found products are stored in the catalogue with their attribution.
- **Bulk**: download `openfoodfacts-products.jsonl.gz` from https://world.openfoodfacts.org/data and filter:
  `npm run import:off -- ./imports/openfoodfacts-products.jsonl.gz --country=switzerland`.
- **Licence duties**: ODbL requires attribution (shown on every product) and that a *publicly distributed*
  derived database is shared under ODbL. Product photos are CC BY-SA and load from OFF's servers; the app shows
  the image licence next to the photo.
- Values per 100 g are used; liquids are detected from the package unit and stored per 100 ml. kcal derived
  from kJ and sodium derived from salt are flagged `derived`.

## USDA FoodData Central

- Bulk JSON downloads from https://fdc.nal.usda.gov/download-datasets (Foundation, SR Legacy, Survey/FNDDS,
  Branded). The importer streams the file, so the multi-GB Branded download works in constant memory:
  `npm run import:usda -- ./imports/FoodData_Central_sr_legacy_food_json_2018-04.json`.
- Optional live search with a free API key (`USDA_ENABLED=true`, `USDA_API_KEY`).
- Nutrient ids are mapped in `src/modules/sources/usda.ts`; energy prefers 1008, then the Atwater values.
  Densities come only from measured volume portions ("1 cup = 244 g").

## Swiss Food Composition Database

- Download `Schweizer_Nahrwertdatenbank.xlsx` from https://naehrwertdaten.ch/en/downloads/ and run
  `npm run import:swiss -- ./imports/Schweizer_Nahrwertdatenbank.xlsx`. Both sheets (generic foods and branded
  products) are imported. "k.A." stays unknown, "Sp." and "<x" become trace (0 with the `trace` flag), values
  marked "Schätzung" get the `estimated` flag, density is kept.
- Terms: free of charge, commercial use allowed, subject to acknowledgement of the source. The acknowledgement
  (including the database version) is stored on every record. The workbook itself is not redistributed here.

## Taiwan Food Nutrient Database

- Download the CSV from https://data.gov.tw/dataset/8543 (食品營養成分資料集, a ZIP holding `20_2.csv`), unzip it
  and run `npm run import:tfda -- ./imports/20_2.csv`. The file has one row per food and nutrient; the importer
  collects each food's rows (about 2 200 foods, updated every three months).
- The English name ("樣品英文名稱") is the record's name, so the photo match finds it from an English description;
  the Chinese name is kept as `names['zh-TW']`, common names ("俗名") and further English names as synonyms. When
  the English name does not say whether the sample was raw or cooked, the sample description does, and
  ", raw" or ", cooked" is added. Foods without an English name (about 440) keep the Chinese one.
- Energy is "修正熱量" (fibre counted at 2 kcal/g, as on Taiwanese labels); carbohydrate is total carbohydrate,
  fibre included, like USDA's. Fatty acid totals are converted from mg to g. Vitamin A is given as retinol
  equivalents and 18:3 is not split into ALA and GLA: both are flagged `estimated`. Vitamin K is the sum of K1
  and the two K2 forms. An empty cell stays unknown.
- Terms: Open Government Data License, version 1.0 (https://data.gov.tw/license). Free use including commercial,
  on condition of the attribution notice the licence prescribes (agency, year, dataset name and version, its
  release statement and the licence link). Every record's attribution carries that notice; the release date in
  it comes from `--version=YYYY-MM-DD` or, without it, from the CSV file's date.

## Your own food tables (CSV)

For foods no other source has (regional dishes, a national composition table under an open licence), a
server admin imports a CSV: one food per row and a header row.

```sh
npm run import:csv -- ./foods.csv --name="Indian Food Composition Tables 2017" --license=CC-BY-4.0 \
  --id=ifct --attribution="National Institute of Nutrition, Hyderabad" --url=https://www.nin.res.in
npm run import:csv -- ./foods.csv --name=... --license=... --dry-run   # what would happen, nothing written
npm run import:csv -- --delete --id=ifct                               # the whole table out again
```

- Columns are found by their header, loosely ("Energy (kcal)", `energy_kcal` and "Calories" are one column):
  `name` (required; also `food`, `description`), `id` (keeps a food the same food when you import again;
  without it the name is the key), `brand`, `category`, `barcode`, `serving` (grams of one serving) with
  `serving_name`, energy in kcal or kJ, `protein`, `carbs`, `fat`, `saturated_fat`, `sugars`, `fibre`, `salt`
  (turned into sodium) and any nutrient under its code from `src/lib/nutrients/registry.ts` (`sodium`,
  `iron`, `vitamin_c`, ...), in that nutrient's unit (mg for sodium and most minerals).
- Values are per 100 g. `--per=ml` makes them per 100 ml, `--per=serving` per serving. Commas, semicolons or
  tabs between fields; with semicolons or tabs a decimal comma works too. `tr` is a trace; an empty cell stays
  unknown. Without energy, it is worked out from protein, carbs and fat (4/4/9) and marked as calculated.
- Every food carries the table's name, licence and attribution; the about page lists each table. Rerunning
  updates the same foods. Diary entries keep their numbers when a table is deleted.

## NIH DSLD

- In the app: "Search the NIH label database" and import a label. From the command line:
  `npm run import:dsld -- --query="magnesium glycinate" --limit=25` or `--ids=…` or `--dir=./seed/dsld`.
- US Supplement Facts declare vitamins and minerals as the nutrient amount, so mineral/vitamin rows are stored
  as declared elemental amounts. Non-nutrient ingredients keep their amount but do not add to nutrient totals.

## Refreshing datasets

1. Download the new file into `./imports` (Compose mounts it read-only into the tools container).
2. Run the importer again. Records are updated in place by `(source, source_id)`; nothing is duplicated.
3. Check `import_runs` for counts and errors. Diary history is unaffected (snapshots).

## Commercial barcode APIs

`src/modules/sources/registry.ts` exposes `registerCommercialProvider(name, factory)`. Implement the
`FoodSourceAdapter` interface (`lookupBarcode`), set `persistable: false` unless your contract allows storing
and showing results to other users, register it and set `COMMERCIAL_BARCODE_PROVIDER=<name>`. Non-persistable
results are logged from a snapshot without entering the shared catalogue. No commercial adapter ships with
openNutrition.
