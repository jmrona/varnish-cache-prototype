# Varnish Prototype Test Runbook

Use this document to rerun the cache behavior scenarios for the local Varnish prototype.

Run all commands from this directory:

```sh
cd /Users/jose.romero/Development/varnish-prototype
```

## 1. Start The Prototype

Default ports:

```sh
docker compose up --build
```

If port `8080` or `8081` is already used by another local project, keep Varnish on `6081` and move only the mock services:

```sh
ORIGIN_HOST_PORT=18080 CONTENT_API_HOST_PORT=18081 docker compose up --build
```

Use another terminal for the curl commands below.

## 2. Check Containers

```sh
docker compose ps
```

Expected:

```text
varnish      Up, port 6081
origin       Up, port 8080 or alternate host port
content-api  Up, port 8081 or alternate host port
```

## 3. Full-Page MISS Then HIT

```sh
curl -i http://localhost:6081/articles/welcome
curl -i http://localhost:6081/articles/welcome
```

Expected:

```text
First response:  X-Cache: MISS
Second response: X-Cache: HIT
```

Useful headers to inspect:

```text
X-Cache
X-Cache-Hits
X-Cache-TTL
X-Cache-Grace
X-Cache-Key-Debug
X-Brand
X-Locale
X-Segment
```

## 4. Brand Creates A Separate Cache Entry

```sh
curl -i -H 'X-Brand: alpha' http://localhost:6081/articles/welcome
curl -i -H 'X-Brand: alpha' http://localhost:6081/articles/welcome
curl -i -H 'X-Brand: beta' http://localhost:6081/articles/welcome
```

Expected:

```text
alpha first request:  X-Cache: MISS
alpha second request: X-Cache: HIT
beta request:         X-Cache: MISS
```

Check that `X-Cache-Key-Debug` contains different `brand=` values.

## 5. Locale Creates A Separate Cache Entry

Using `X-Locale`:

```sh
curl -i -H 'X-Locale: fr-FR' http://localhost:6081/articles/welcome
curl -i -H 'X-Locale: fr-FR' http://localhost:6081/articles/welcome
```

Using `Accept-Language`:

```sh
curl -i -H 'Accept-Language: es-ES,es;q=0.9' http://localhost:6081/articles/welcome
curl -i -H 'Accept-Language: es-ES,es;q=0.9' http://localhost:6081/articles/welcome
```

Expected:

```text
Same locale repeated: MISS then HIT
Different locale:     separate cache key
```

`X-Locale` takes precedence over `Accept-Language`.

## 6. Segment Creates A Separate Cache Entry

```sh
curl -i -H 'X-Segment: premium' http://localhost:6081/articles/welcome
curl -i -H 'X-Segment: premium' http://localhost:6081/articles/welcome
curl -i -H 'X-Segment: anonymous' http://localhost:6081/articles/welcome
```

Expected:

```text
premium first request:  X-Cache: MISS
premium second request: X-Cache: HIT
anonymous request:      separate cache key
```

## 7. Authorization Bypasses Shared Cache

```sh
curl -i -H 'Authorization: Bearer test-token' http://localhost:6081/articles/welcome
curl -i -H 'Authorization: Bearer test-token' http://localhost:6081/articles/welcome
```

Expected:

```text
Both responses: X-Cache: PASS
```

The response should not be stored in Varnish.

## 8. Session Cookie Bypasses Shared Cache

```sh
curl -i -H 'Cookie: session=abc123' http://localhost:6081/articles/welcome
curl -i -H 'Cookie: session=abc123' http://localhost:6081/articles/welcome
```

Expected:

```text
Both responses: X-Cache: PASS
```

The VCL intentionally does not vary on the raw `Cookie` header.

## 9. Suggested Articles Fragment Cache

```sh
curl -i 'http://localhost:6081/fragments/suggested-articles?slug=welcome'
curl -i 'http://localhost:6081/fragments/suggested-articles?slug=welcome'
```

Expected:

```text
First response:  X-Cache: MISS
Second response: X-Cache: HIT
TTL header:      X-Cache-TTL: 120s
```

## 10. Ad Fragment Cache

```sh
curl -i 'http://localhost:6081/fragments/ad?placement=sidebar'
curl -i 'http://localhost:6081/fragments/ad?placement=sidebar'
```

Expected:

```text
First response:  X-Cache: MISS
Second response: X-Cache: HIT
TTL header:      X-Cache-TTL: 30s
```

## 11. Account Fragment Does Not Cache

```sh
curl -i http://localhost:6081/fragments/account
curl -i http://localhost:6081/fragments/account
```

Expected:

```text
Both responses: X-Cache: PASS
Cache-Control:  no-store, private
```

## 12. Grace / Stale Serving When Origin Is Down

Warm a specific cache key:

```sh
curl -i -H 'X-Brand: grace-demo' -H 'X-Locale: en-US' -H 'X-Segment: anonymous' http://localhost:6081/articles/grace
```

Wait for the article TTL to expire:

```sh
sleep 65
```

Stop only the origin, then wait for the Varnish health probe to mark it sick:

```sh
docker compose stop origin
sleep 6
```

Request the exact same cache key:

```sh
curl -i -H 'X-Brand: grace-demo' -H 'X-Locale: en-US' -H 'X-Segment: anonymous' http://localhost:6081/articles/grace
```

Expected:

```text
Response still succeeds even though origin is stopped.
X-Cache: HIT
Body timestamp is the original warmed response.
```

Restart origin:

```sh
docker compose start origin
```

Important: if you skip the `sleep 65`, the object is still fresh. That proves a normal HIT, not grace/stale behavior.

## 13. Confirm Internal Headers Are Stripped

```sh
curl -i http://localhost:6081/articles/welcome
```

Expected:

```text
X-Origin-Provenance is not returned
X-Internal-Renderer is not returned
```

These are mock provenance-style headers added by origin and stripped by Varnish.

## 14. Inspect Varnish Counters

```sh
docker compose exec varnish varnishstat -1 -f MAIN.cache_hit -f MAIN.cache_miss
```

Expected: counters increase as you run HIT/MISS scenarios.

## 15. Inspect Varnish Logs

Container logs:

```sh
docker compose logs -f varnish
```

Detailed request logs:

```sh
docker compose exec varnish varnishlog -g request
```

Stop `varnishlog` with `Ctrl-C`.

## 16. Clear The Cache During Development

Restart only Varnish:

```sh
docker compose restart varnish
```

The next cacheable request should be a `MISS` again.

## 17. Stop Everything

```sh
docker compose down
```

## Quick Smoke Test

Use this after changing VCL to verify the basics quickly:

```sh
docker compose restart varnish
curl -i http://localhost:6081/articles/smoke
curl -i http://localhost:6081/articles/smoke
curl -i -H 'Authorization: Bearer test-token' http://localhost:6081/articles/smoke
curl -i 'http://localhost:6081/fragments/ad?placement=sidebar'
curl -i 'http://localhost:6081/fragments/ad?placement=sidebar'
```

Expected sequence:

```text
Article: MISS then HIT
Authorized article: PASS
Ad fragment: MISS then HIT
```
