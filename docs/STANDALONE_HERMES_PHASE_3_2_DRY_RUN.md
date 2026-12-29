# Phase 3.2 Legacy Prospect Backfill Reconciliation — DRY-RUN (no DB writes)

- **Source file:** `/root/.hermes/agency-prospects.jsonl` (`50` lines)
- **Source SHA-256:** `5fa7d4b7af5c6f9054b1ccf1c6cb0585a22393ab0b1449d9eaefd76634377c81`
- **Target DB:** `/root/.hermes/standalone-leadgen/data/agency_leads.sqlite` (`8` existing prospects before run)
- **Approved rows:** `36` (`#2-3, #5-12, #14-17, #21-29, #31-38, #41-45`)
- **Excluded manual-review rows verified:** `14` (not imported)

## Summary

| Metric | Count |
|---|---:|
| Approved source rows | 36 |
| Valid candidates | 36 |
| Invalid candidates | 0 |
| Exact matches vs existing SQLite | 0 |
| Duplicates within approved batch | 0 |
| Shared/unsafe domains | 0 |
| Ambiguous matches | 0 |
| Eligible for insertion | 36 |

## Per-Record Reconciliation (36 Approved Rows)

| Row | Business Name | Original Website URL | Proposed Normalized Domain | Existing Match | Outcome | Status / DNC / Conf / Provenance | Reason |
|---:|---|---|---|---|---|---|---|
| #2 | The Freeme Space | https://thefreemespace.com/ | `thefreemespace.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #3 | Zuzu Delights | https://zuzudelights.com/ | `zuzudelights.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #5 | WashAmClean | https://washamclean.com/ | `washamclean.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #6 | Laraholic LTD | https://laraholic.ng/ | `laraholic.ng` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #7 | Ifeco Worldwide Wears & Designers House | https://ifecoworldwidedesigners.online/ | `ifecoworldwidedesigners.online` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #8 | Libertine Resort | https://libertinelagos.com/ | `libertinelagos.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #9 | Uno Hardware | https://unohardware.com/ | `unohardware.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #10 | Dooshima Beach Club Lagos | https://dooshimabeachlagos.com/ | `dooshimabeachlagos.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #11 | Lois Signature Makeup Studio | https://loissignature.com/ | `loissignature.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #12 | Diva Cakes | https://divacakes.com.ng/ | `divacakes.com.ng` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #14 | MIEN TREATS | https://mientreats.com/ | `mientreats.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #15 | Love & Treats | https://lovetreats.com.ng/ | `lovetreats.com.ng` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #16 | Vaniti Lagos | https://vanitilagos.com/ | `vanitilagos.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #17 | Nimbus Nook Apartments | https://nimbusnookapartments.com/ | `nimbusnookapartments.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #21 | Laundry4all | https://laundry4all.com/ | `laundry4all.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #22 | O'math Truck Driving School | https://omathtruckdrivingschool.com/ | `omathtruckdrivingschool.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #23 | Absolute HSE Co. | https://absolutehseco.org/ | `absolutehseco.org` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #24 | Astra Cleaners | https://astracleaners.com/ | `astracleaners.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #25 | Fateema Laundromat | https://fateemalaundry.com/ | `fateemalaundry.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #26 | Xplora Bliss Travels | https://xplorabliss.com/ | `xplorabliss.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #27 | Zoab Leisure Lifestyle | https://zoablifestyle.com/ | `zoablifestyle.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #28 | Boatcruiselagos | https://boatcruiselagos.com/ | `boatcruiselagos.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #29 | Terraform Hotel | https://terraformhotel.com/ | `terraformhotel.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #31 | Aquile Superior Prints | https://aqsprint.com/ | `aqsprint.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #32 | Captures Studio | https://capturesstudio.ng/ | `capturesstudio.ng` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #33 | Tocar Hire | https://tocarhirecarrental.com.ng/ | `tocarhirecarrental.com.ng` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #34 | Dumotride Car Rentals | https://dumotridecarrentals.com.ng/ | `dumotridecarrentals.com.ng` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #35 | Safety Plus Car Hire | https://safetypluscarhire.com/ | `safetypluscarhire.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #36 | Spin Cycle Pro | https://spincyclepro.com/ | `spincyclepro.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #37 | Caperberry Laundry | https://caperberrylaundry.com/ | `caperberrylaundry.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #38 | MACKO Laundry | https://mackoglobal.com/ | `mackoglobal.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #41 | POLITYMOS LTD | https://politymos.com/ | `politymos.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #42 | Lekki Laundry & Dry Cleaning Hub | https://lekkilaundry.com.ng/ | `lekkilaundry.com.ng` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #43 | Wash Depot Laundry Express | https://washdepotlaundryexpress.com/ | `washdepotlaundryexpress.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #44 | Washneat | https://washneat.com/ | `washneat.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |
| #45 | Pepe Sparkle Laundry | https://pepesparklelaundry.com/ | `pepesparklelaundry.com` | None | `eligible` | `new` / `1` / `low` / `legacy_jsonl_backfill` | Validated clean approved legacy record; ready as restricted dedupe seed. |

## Excluded Rows Verified Untouched (14 Rows)

| Row | Business Name | Legacy Domain | Note |
|---:|---|---|---|
| #1 | Rigga Lagos | `riggalagos.com` | Manual review / exclusion |
| #4 | Ronniespecials | `ronniespecials.com` | Manual review / exclusion |
| #13 | Hans & René | `hansandrene.com` | Manual review / exclusion |
| #18 | Jbloomify Nails & Beauty | `jbloomify-nailsandbeauty.lovable.app` | Manual review / exclusion |
| #19 | Koko's Luxury Spa | `cal.com` | Manual review / exclusion |
| #20 | Ade’s Luxury Massage & Spa | `adeluxurymassage.lovable.app` | Manual review / exclusion |
| #30 | Swiss Waves | `swisswaves.online` | Manual review / exclusion |
| #39 | Dough-Re-Mi Bakery | `vinacreationz.com` | Manual review / exclusion |
| #40 | Cakes by Tegz | `cakesbytegz.com` | Manual review / exclusion |
| #46 | Tito Cakes & Events | `titocakesandevents.com` | researched; alias exclusion unconfirmed; hold outreach |
| #47 | Paradis Lagos | `paradislagos.com` | researched; alias exclusion unconfirmed; hold outreach |
| #48 | Dulles Lagos | `dulleslagos.com` | researched; alias exclusion unconfirmed; hold outreach |
| #49 | Salt Beach | `mysaltbeach.com` | researched; alias exclusion unconfirmed; hold outreach |
| #50 | BeautyKrest Spa & Salon | `beautykrest.com.ng` | researched; alias exclusion unconfirmed; hold outreach |
