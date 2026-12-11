# Work Context: K1B Instrument ITRs and Turnover

Paste or attach this file at the start of a new work chat.

## Who I am and what I do
- Instrumentation document control / pre-commissioning on the **K1B Well Pad Project** (Kinosis K1B, contract CA23007, client COOEC Canada, contractor Yanda).
- I prepare, fill, sign and file instrument ITRs (check sheets) and datasheets for turnover, and answer the turnover coordinator's missing-ITR lists.
- QC sign-off on ITRs and As Built stamps: **Levy Ostrup**.

## How I want answers
- Short and direct. Lists I can copy and paste.
- "Simplified" means bare minimum: e.g. a sheet with only Tag | Serial #.
- Zips: clean. Files named by tag only, organized in folders, no notes, readmes or comments inside.
- Ask before guessing a serial. Never invent readings or inspection results.

## Where things live (Google Drive)
- **GIM GONCHO** (main turnover folder): `10QkZAo0f3-GCHfHNQ2u6DDm357JkTz1x`
  - Instrument ITRs by area: Pad A (100), Pad R (200), Equipment Modules, Drain Area 1 (29151/29203), Drain Area 2 (29152/29203)
  - `5. To Be Reviewed`, `6. Datasheets` (6.4 = Drain Areas)
- **Equipment_Inspection_Tracker** (field inspection data, serials, sign dates): `1_V3BKJGQ3A01fnsyfLFUxyp5_XM6--Fe`. Check here first for serials.
- Other trackers: E&I ITR log, deficiency tracker (DEF-xxxx), instrument master list (484 tags).
- Scanned calibration certificates: "Sharp Scanner_2026…" PDFs in the Certificate List folder (Emerson / WIKA certs).
- Repo: `Sensei_Index_4.0/` has the PDF templates, field maps and exporters (transmitter, valve, gauge).

## Do not touch
- Levy's folder: `1rr_RYihrkxrwCTjUrIucvTVINu_mblP6`
- "Pre Commision ETA'S Waled & Levy Do not touch.xlsx"
- "(ONLY CLAUDIO1 CAN LOOK AT THIS)DATASHEETS"
- Don't overwrite the live shared tracker. Make a new copy instead.

## Forms and conventions
- **Transmitter ITR** (YCQP-E&I-201): tag, service, P&ID, line, make, model, serial, ranges; test equipment Crystal IS33 4530-525617 (cal 2026-07-02) + Emerson TREX 210100082367 (cal 2026-07-31).
- **Valve ITR** (YCQP-E&I-204): actuator / valve / positioner / limit / solenoid serials; checkboxes for valve type, ANSI class and rating, flanged. XV = "Other: XV".
- **Gauge ITR** (Gauge Inspection Record): serial = **WIKA calibration certificate number**.
- Rotork electric actuators: the PZT/XZT position transmitter is built in, so it is covered by the PV/XV ITR (no separate ITR).
- Final files are **flattened** (no fillable fields), ticks drawn in.
- **Datasheet "stamped"** = Levy's "AS BUILT MARK UP" stamp on page 2, with the date filled in.
- Dates: Pad R signed **2026-11-21**; drain area transmitters 2026-08-30, valves 2026-09-07; drain batch sent Dec 10 dated **2026-08-21** (when I checked them).

## Status (as of 2026-12-11)
**Pad R:** 178 of 180 tags signed. E and N TITs (TIT-20x0E/N, TIT-2040N) do not exist; drop them.
- Still need serials: XV-2300, XV-2301 (no ITR yet), FV-2065 and TIT-2100 (signed, serial blank).
- Models known: XV-2300/2301 = Flowserve LPC-10A-220L-SR04 actuator, valve 2TF15RBPLF2, DVC-6200 AD positioner. FV-2065 = 88 actuator, 88-21000 valve, SVI3 positioner, CRN 0C18929.52.

**Drain areas (coordinator list, sent as Drain_Area.zip):**
- Signed ITRs: 29151-LIT-0105, PIT-0105 (s/n 26SIPG3884537), PSH-0106, PV-0105, XV-0102, XV-0103, XV-0104, 29152-LIT-0205.
- As Built stamped datasheets: those 8 + XV-0101.
- Missing: **29151-XV-0101** ITR (no serial or inspection record).
- Ask coordinator if N/A: PSE-0106 (rupture disc), PZT-0105, XZT-0101 to 0104. Piping and vessel (V-001) rows are other disciplines.
- Open deficiencies: DEF-0211 to 0217 (cable tags etc.), DEF-0204 (LIT-0205).

**Not yet uploaded to Drive:** all ITRs made in Nov–Dec (Pad R batch incl. TIT-2500, TIT-2300, PIT-2171/2173, PIT-2520/2521/2600, PV-2200, XV-2520, PG-2102/2105, and the drain batch).

## Serials I've given (for reference)
| Tag | Serial |
|---|---|
| PIT-2520 | 26SIPG3884508 |
| PIT-2521 | 26SIPG3884507 |
| PIT-2600 | 26SIPG3884524 |
| PY-2200 (PV-2200 positioner) | F005446232 |
| XV-2520 / XY-2520 positioner | F005266359 |
| PIT-2171 | 26SIPG3884465 |
| PIT-2173 | 26SIPG3884463 |
| TIT-2500 | 26SITC3662865 |
| TIT-2300 | 26SITC3660236 |
| PG-2102 / PG-2105 (cert no.) | 109742 / 109778 |
| 29151-LIT-0105 | 25GORD0808552 |
| 29152-LIT-0205 | 25GORD0808550 |
| 29151-PIT-0105 | 26SIPG3884537 |
| 29151-PSH-0106 | 251205015 |
| 29151-PV-0105 actuator | 6X00142756 |
| 29151-XV-0102 actuator | 6X00119548 |
| 29151-XV-0103 actuator | 6X00116133 |
| 29151-XV-0104 actuator | 6X00116134 |
