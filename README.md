# sushiro-data

Open history of live waits and reservation-slot counts for Sushiro Hong Kong branches, collected politely
for [sushiro.sandolife.site](https://sushiro.sandolife.site) ("best time to go" averages).

- Live waits every ~15 min (one request); slot-count snapshot at most hourly (sequential, paced).
- Identifies itself as `SandolifeSushiroCollector/1.0 (+https://sushiro.sandolife.site)`.
- On HTTP 403/429 it **stops and backs off** (6h, doubling, max 48h). No retries around a block.
- Files: `stats.json` (running average wait (minutes) by store × weekday × HK hour), `data/waits/`, `data/slots/`, `state.json`.
- Unofficial; not affiliated with Sushiro. Data is for information only.
