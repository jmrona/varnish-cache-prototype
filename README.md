# Local Varnish Edge-Caching Prototype

Small Docker Compose prototype for learning Varnish as an edge cache in front of a renderer. The focus is Varnish behavior: cache lookup, HIT/MISS/PASS, cache keys, public variants, TTLs, grace/stale, private bypass, fragment TTLs, and stripping internal provenance headers.

For a repeatable command-by-command test plan, see [`TESTING.md`](./TESTING.md).

For a local Kubernetes version of the same idea, see [`k8s/README.md`](./k8s/README.md).

## Services

| Service | URL | Purpose |
|---|---:|---|
| Varnish | http://localhost:6081 | Edge cache under test |
| Origin | http://localhost:8080 | Minimal HTML renderer mock |
| Content API | http://localhost:8081 | Minimal JSON content mock |

## Start

```sh
docker compose up --build
```

Use a second terminal for curl commands.

If another local project already owns port `8080`, keep Varnish on `6081` and start the mocks on alternate host ports:

```sh
ORIGIN_HOST_PORT=18080 CONTENT_API_HOST_PORT=18081 docker compose up --build
```

## Article Through Varnish

```sh
curl -i http://localhost:6081/articles/welcome
```

Expected headers include `X-Cache: MISS`, `X-Cache-TTL: 60s`, `X-Cache-Grace: 300s`, and `X-Cache-Key-Debug`.

## MISS Then HIT

```sh
curl -i http://localhost:6081/articles/welcome
curl -i http://localhost:6081/articles/welcome
```

Expected: first response is `X-Cache: MISS`; second response is `X-Cache: HIT` with `X-Cache-Hits` greater than `0`.

## Brand Variation

```sh
curl -i -H 'X-Brand: alpha' http://localhost:6081/articles/welcome
curl -i -H 'X-Brand: alpha' http://localhost:6081/articles/welcome
curl -i -H 'X-Brand: beta' http://localhost:6081/articles/welcome
```

Expected: `alpha` warms one cache entry; `beta` is a separate `MISS`. Check `X-Cache-Key-Debug` and `X-Brand`.

## Locale Variation

```sh
curl -i -H 'X-Locale: fr-FR' http://localhost:6081/articles/welcome
curl -i -H 'X-Locale: fr-FR' http://localhost:6081/articles/welcome
curl -i -H 'Accept-Language: es-ES,es;q=0.9' http://localhost:6081/articles/welcome
```

Expected: `fr-FR` and `es-ES` are separate cache entries. `X-Locale` takes precedence over `Accept-Language`.

## Segment Variation

```sh
curl -i -H 'X-Segment: anonymous' http://localhost:6081/articles/welcome
curl -i -H 'X-Segment: premium' http://localhost:6081/articles/welcome
curl -i -H 'X-Segment: premium' http://localhost:6081/articles/welcome
```

Expected: `anonymous` and `premium` are separate cache entries. The second `premium` request is a `HIT`.

## Authorization Bypass

```sh
curl -i -H 'Authorization: Bearer test-token' http://localhost:6081/articles/welcome
curl -i -H 'Authorization: Bearer test-token' http://localhost:6081/articles/welcome
```

Expected: both responses are `X-Cache: PASS` and are not stored.

## Session Cookie Bypass

```sh
curl -i -H 'Cookie: session=abc123' http://localhost:6081/articles/welcome
curl -i -H 'Cookie: session=abc123' http://localhost:6081/articles/welcome
```

Expected: both responses are `X-Cache: PASS`. Varnish does not vary on the raw cookie header.

## Fragment Caching

Suggested articles are cacheable for 120 seconds:

```sh
curl -i 'http://localhost:6081/fragments/suggested-articles?slug=welcome'
curl -i 'http://localhost:6081/fragments/suggested-articles?slug=welcome'
```

Expected: `MISS` then `HIT`, with `X-Cache-TTL: 120s`.

Ads are cacheable for 30 seconds:

```sh
curl -i 'http://localhost:6081/fragments/ad?placement=sidebar'
curl -i 'http://localhost:6081/fragments/ad?placement=sidebar'
```

Expected: `MISS` then `HIT`, with `X-Cache-TTL: 30s`.

Account fragments are private and never shared-cacheable:

```sh
curl -i http://localhost:6081/fragments/account
curl -i http://localhost:6081/fragments/account
```

Expected: both responses are `X-Cache: PASS` and include `Cache-Control: no-store, private`.

## Grace / Stale When Origin Is Down

Grace only proves stale serving after the object's TTL has expired. Use the exact same cache key headers for warmup and stale requests.

```sh
curl -i -H 'X-Brand: grace-demo' -H 'X-Locale: en-US' -H 'X-Segment: anonymous' http://localhost:6081/articles/grace
sleep 65
docker compose stop origin
sleep 6
curl -i -H 'X-Brand: grace-demo' -H 'X-Locale: en-US' -H 'X-Segment: anonymous' http://localhost:6081/articles/grace
docker compose start origin
```

Expected: after the wait and while origin is stopped, Varnish serves the stale cached article during the 5 minute grace window. The response should still include the original body timestamp and `X-Cache: HIT`.

The `sleep 6` after stopping origin gives Varnish's health probe time to mark the backend sick.

If you skip `sleep 65`, the object is still fresh, so the result demonstrates a normal HIT rather than grace.

## Purge Or Restart Cache During Development

This prototype does not add a production purge API. Restart Varnish to clear its in-memory cache:

```sh
docker compose restart varnish
```

Or stop everything and remove containers:

```sh
docker compose down
```

## Inspect Varnish Logs

Container logs:

```sh
docker compose logs -f varnish
```

Detailed request logs with `varnishlog`:

```sh
docker compose exec varnish varnishlog -g request
```

Cache counters with `varnishstat`:

```sh
docker compose exec varnish varnishstat
```

## What This Teaches

- Full-page edge caching for public HTML.
- Fragment endpoints with different TTLs from pages.
- Cache-key variation by brand, locale, and public segment.
- Why shared caches must bypass authenticated/session traffic.
- Why raw cookies should not be part of the public cache key.
- TTL versus grace: fresh HITs differ from stale objects served while origin is unavailable.
- Debug headers and safe stripping of internal provenance headers at the edge.

## Limitations

- This uses open-source Varnish locally, not Varnish Enterprise.
- There is no Kubernetes, TLS termination, GeoIP routing, real purge API, shielding, or autoscaling.
- There is no ESI implementation; fragment endpoints are separate URLs for experimentation.
- Grace behavior is a local approximation of edge stale serving, not a full production failure strategy.
- The origin/content API are intentionally thin mocks, not production render or content services.
