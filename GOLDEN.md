# Golden checks — Product Recall Watch

Golden call (trust page sample): recall_check with query
"Vuly Play". Expected: verdict RECALLED with the CPSC record for
recall 27137 (Vuly Play playground equipment, American Play,
2026-12-17) among the matches, because the CPSC search window
covers the last 365 days.

Clean control: recall_check with a vehicle that returns live
NHTSA data (Ford F-150 2021, 29 campaigns at source probe on
2026-12-30) and a nonsense product query ("zzqx nonexistent
product") which must return the NO MATCH verdict with sources
named, never an error.
