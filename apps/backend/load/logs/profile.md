| Piece | median ms | p95 ms |
|---|---|---|
| dashboard: one count query (clients) | 2.7 | 5.2 |
| dashboard: all 13 count/aggregate queries, sequential | 28.6 | 45.1 |
| dashboard: all 13 in parallel (as the app does, 10 + 3) | 11.9 | 22.0 |
| dashboard: views30 fetch (6864 snapshot rows, 90 days) | 168.6 | 234.1 |
| analytics: published posts (316) | 10.3 | 13.2 |
| analytics: all-time snapshots of those posts (6864 rows, IN list of 316) | 191.6 | 303.0 |
| ops: S3 HeadBucket (storage health probe, every request) | 11.4 | 17.2 |
| ops: fs.statfs (disk) | 0.3 | 0.4 |
| ops: playwright chromium.executablePath() + existsSync (sync, every request) | 0.1 | 0.2 |

**views30 snapshots**

```
Seq Scan on analytics_snapshots  (cost=0.00..201.54 rows=6836 width=112) (actual time=0.027..1.439 rows=6864 loops=1)
  Filter: ((day >= '2026-08-28'::date) AND (workspace_id = '01a218c2-8970-7192-a4b8-1ea42e5e9876'::uuid))
  Buffers: shared hit=99
Planning:
  Buffers: shared hit=170
Planning Time: 2.380 ms
Execution Time: 2.020 ms
```

**analytics: published posts**

```
Seq Scan on posts  (cost=0.00..19.89 rows=326 width=172) (actual time=0.013..0.161 rows=316 loops=1)
  Filter: ((workspace_id = '01a218c2-8970-7192-a4b8-1ea42e5e9876'::uuid) AND (status = 'published'::text))
  Buffers: shared hit=15
Planning:
  Buffers: shared hit=132
Planning Time: 1.856 ms
Execution Time: 0.225 ms
```

**dashboard: ai_usage month sum**

```
Aggregate  (cost=44.52..44.53 rows=1 width=32) (actual time=0.773..0.774 rows=1 loops=1)
  Buffers: shared hit=35
  ->  Seq Scan on ai_usage  (cost=0.00..43.16 rows=544 width=3) (actual time=0.019..0.609 rows=571 loops=1)
        Filter: ((at >= '2026-11-01 00:00:00+00'::timestamp with time zone) AND (workspace_id = '01a218c2-8970-7192-a4b8-1ea42e5e9876'::uuid))
        Buffers: shared hit=35
Planning:
  Buffers: shared hit=86
Planning Time: 2.368 ms
Execution Time: 0.926 ms
```
