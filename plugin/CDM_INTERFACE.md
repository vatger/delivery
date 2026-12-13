# Delivery ↔ CDM plugin (rpuig2001/CDM)

How Delivery uses the CDM plugin. There is no API between the two: Delivery only triggers the CDM plugin's own tag
functions in EuroScope and reads what CDM shows. If anything listed here changes on the CDM side, please tell us
(issue in `vatger/delivery`).

## Where CDM functions run

- Only in the EuroScope of the **CDM master** of the airport. Delivery's backend reads the masters from
  `GET https://api.viffsys.com/airport`: every listed `position` is master, compared with the ES login of each
  controller connected to Delivery (relief logins such as `EDDF__DEL` included). A CDM slave never gets a CDM function
  from Delivery.
- On the master, `DeliveryPlugin.cpp` calls `StartTagFunction(callsign, nullptr, 0, itemString, "CDM Plugin", id, …)`
  on the flight. CDM's own checks (`master`, `AtcMe`, ground state) still decide whether it does anything.
- No master, a master without Delivery, or an unknown CDM version: Delivery sends nothing and shows why.

## Functions and ItemString

`CDM_FUNCTIONS` in `DeliveryPlugin.cpp`. IDs are `TAG_FUNC_*` from `src/models/Constant.hpp`.

| Delivery | ID | CDM constant | ItemString |
|---|---|---|---|
| readyTobt | 114 | READYTOBT | callsign |
| asrtRea | 155 | TOGGLEASRTREA | callsign |
| setRea / removeRea | 139 / 138 | NETWORK_SET_REA / NETWORK_REMOVE_REA | callsign |
| setTobt | 116 | NEWTOBT | `HHMM`, or `""` to remove the TOBT |
| toggleAsrt | 107 | TOGGLEASRT | callsign |
| readyEobt / setEobt / eobtToTobt | 163 / 101 / 117 | READYEOBT / NEWEOBT / EOBTTOTOBT | callsign / `HHMM` / callsign |
| addTsac / setTsac / removeTsac | 103 / 105 / 156 | ADDTSAC / NEWTSAC / REMOVETSAC | callsign / `HHMM` / callsign |
| deiceNone, deiceStand, deiceRemote1–5 | 142, 143, 146–150 | DEICE_* | callsign |
| removeCtot / disableCtot / enableCtot | 109 / 135 / 136 | REMOVECTOT / DISABLECTOT / ENABLECTOT | callsign |
| setManualCtot / removeManualCtot | 131 / 124 | MODIFYMANCTOT / REMOVEMANCTOT | `HHMM` / callsign |
| evSlotToTobt / evSlotToCtot | 157 / 129 | EvCTOTtoTOBT / EvCTOTtoCTOT | callsign |
| addCtoc / setCtoc / removeCtoc | 158 / 162 / 159 | ADDCTOC / NEWCTOC / REMOVECTOC | callsign / `HHMM` / callsign |
| setCdt | 132 | TRY_TO_SET_CDT | `HHMM` |
| startupClear | 166 | STARTUP_CLEAR | a frequency of `<StartupFrequencies>` in CDMconfig.xml, e.g. `121.855` |

- Times are always exactly 4 digits, `HHMM` UTC (checked by the backend: `^([01]\d|2[0-3])[0-5]\d$`), as typed into
  CDM's own edit popups. Never seconds, never a TSAT.
- `startupClear` is only sent for a flight whose CDM server request is `STUP` (silent VDGS request).

## CDM versions

`CDM.dll` has no version resource. The plugin reads the version string next to the author (`Roger Puig`) among the
`CPlugIn` arguments in the DLL. Delivery runs the functions above for CDM **2.29.1 to 2.32.x** (`startupClear` from
2.32), checked against `Constant.hpp` of every release. No ID was ever reused for another function. Any other version,
or one that cannot be read: no CDM functions.

## What Delivery reads

- Flight strip annotation 0, read only: `ASRT/TSAC/TOBT/TSAT/TTOT/deIce/ecfmpId/manualCtot/CTOC/setBy/…`. Times of 4 or
  6 digits are accepted, anything else is ignored. Delivery never writes any annotation.
- `GET https://api.viffsys.com/ifps/depAirport?airport=<ICAO>` (times, network status, `cdmData.request`, `cdmData.reqDeIce`) and
  `GET https://api.viffsys.com/airport` (masters), without API key.
- `CDMconfig.xml` next to `CDM.dll`: `<StartupFrequencies>`.

## Scratchpad

- Ground states go as the GRP scratchpad broadcast (set the code, then restore the old text). vSID requests go as
  vSID's `.vsid_req_<type>/<unix s>` broadcast; Delivery ends finished clearance and start-up requests with `No Req`.
- When restoring the text, Delivery drops any `.vsid_req_…/<n>` it finds in it. This includes CDM's own
  `.VSID_REQ_…` from its vSID mode, which may still be in the scratchpad, so Delivery never sends a request again.
