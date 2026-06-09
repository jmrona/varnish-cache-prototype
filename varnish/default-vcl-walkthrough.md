# `default.vcl` Walkthrough

This document explains `default.vcl` line by line for someone learning Varnish and edge caching.

VCL means **Varnish Configuration Language**. It tells Varnish:

- Which backend/origin to talk to.
- Which requests are safe to cache.
- How to build the cache key.
- How long to cache each route.
- When to bypass cache.
- Which debug headers to return.

## Mental Model

A request goes through these main stages:

```text
Browser
  -> vcl_recv              decide cache or pass
  -> vcl_hash              build cache key
  -> cache lookup
  -> vcl_backend_response  if MISS, decide how response is stored
  -> vcl_deliver           send response to browser
```

Useful VCL variables:

```text
req     = incoming browser request
bereq   = backend request sent from Varnish to origin
beresp  = backend response from origin to Varnish
resp    = final response from Varnish to browser
obj     = cached object, if Varnish found one
```

## Lines 1-3

```vcl
vcl 4.1;
```

This says the file uses VCL version `4.1`.

```vcl
import std;
```

Imports Varnish's standard helper library. This is common in VCL prototypes.

## Lines 5-18: Backend Definition

```vcl
backend default {
```

Defines the origin server Varnish should fetch from when it has a cache miss.

```vcl
    .host = "origin";
```

The backend hostname is `origin`. In Docker Compose, services can reach each other by service name, so this points to the `origin` container.

```vcl
    .port = "8080";
```

Varnish sends backend traffic to port `8080` inside the Docker network.

```vcl
    .connect_timeout = 2s;
```

Varnish waits up to 2 seconds to establish a TCP connection to origin.

```vcl
    .first_byte_timeout = 5s;
```

After connecting, Varnish waits up to 5 seconds for the first byte of response.

```vcl
    .between_bytes_timeout = 2s;
```

Once the response starts, Varnish waits up to 2 seconds between chunks of response data.

```vcl
    .probe = {
```

Starts a health check definition. This is important for grace/stale behavior because Varnish needs to know whether the backend is healthy.

```vcl
        .url = "/health";
```

Varnish checks `http://origin:8080/health`.

```vcl
        .interval = 2s;
```

Run the health check every 2 seconds.

```vcl
        .timeout = 1s;
```

Each health check must respond within 1 second.

```vcl
        .window = 3;
```

Varnish looks at the last 3 health checks.

```vcl
        .threshold = 2;
```

At least 2 of the last 3 checks must pass for the backend to be considered healthy.


## Lines 20-42: `normalise_context`

```vcl
sub normalise_context {
```

Defines a reusable function. This function normalizes request headers that affect cache variation.

Normalize means: make sure the value is predictable and always exists.

```vcl
    # Keep cache variants intentional: brand, locale, and public segment only.
```

Comment explaining the goal. We do not want random headers or cookies creating infinite cache variants.

```vcl
    if (!req.http.X-Brand) {
```

Checks whether the incoming request is missing `X-Brand`.

```vcl
        set req.http.X-Brand = "default";
```

If missing, use `default`.


```vcl
    if (req.http.X-Locale) {
```

If the request has `X-Locale`, use it as the preferred locale.

```vcl
        set req.http.X-Normalized-Locale = regsub(req.http.X-Locale, "^([^,; ]+).*$", "\1");
```

Extracts the first clean locale token.

Example:

```text
X-Locale: fr-FR
```

becomes:

```text
fr-FR
```

The regex means: take everything until a comma, semicolon, or space.

```vcl
    } elseif (req.http.Accept-Language) {
```

If `X-Locale` is missing, fall back to `Accept-Language`.

```vcl
        set req.http.X-Normalized-Locale = regsub(req.http.Accept-Language, "^([^,; ]+).*$", "\1");
```

Extracts the first language from `Accept-Language`.

Example:

```text
Accept-Language: es-ES,es;q=0.9
```

becomes:

```text
es-ES
```

This avoids varying on the entire `Accept-Language` header, which can be huge and browser-specific.

```vcl
    } else {
```

If neither `X-Locale` nor `Accept-Language` exists.

```vcl
        set req.http.X-Normalized-Locale = "en";
```

Default locale is `en`.


```vcl
    if (!req.http.X-Segment) {
```

Checks whether `X-Segment` is missing.

```vcl
        set req.http.X-Segment = "anonymous";
```

Defaults public segment to `anonymous`.


```vcl
    set req.http.X-Cache-Key-Debug = req.url
```

Starts building a debug string that shows what Varnish used as the logical cache key.

```vcl
        + "|brand=" + req.http.X-Brand
```

Adds the brand to the debug key.

```vcl
        + "|locale=" + req.http.X-Normalized-Locale
```

Adds the normalized locale.

```vcl
        + "|segment=" + req.http.X-Segment;
```

Adds the segment.

Example debug header:

```text
/articles/welcome|brand=alpha|locale=en|segment=premium
```

## Lines 44-46: `mark_pass`

```vcl
sub mark_pass {
```

Defines another small helper function.

```vcl
    set req.http.X-Cache-Pass = "1";
```

Adds an internal request header saying: this request intentionally bypassed cache.

This is not from the browser. We set it ourselves so later, in `vcl_deliver`, we can return:

```text
X-Cache: PASS
```


## Lines 48-79: `vcl_recv`

```vcl
sub vcl_recv {
```

This is the first major Varnish hook. It runs when Varnish receives a request from the browser.

This is where you decide:

```text
Should I cache this?
Should I bypass cache?
Should I modify the request before lookup?
```

```vcl
    call normalise_context;
```

Runs the normalization function from earlier. This guarantees that `X-Brand`, `X-Normalized-Locale`, and `X-Segment` exist before cache lookup.

```vcl
    # Only GET and HEAD are shared-cache candidates.
```

Shared caches usually only cache safe read-only methods.

```vcl
    if (req.method != "GET" && req.method != "HEAD") {
```

If the request is not `GET` and not `HEAD`, such as `POST`, `PUT`, `PATCH`, or `DELETE`.

```vcl
        call mark_pass;
```

Mark it as a pass for debug purposes.

```vcl
        return (pass);
```

Tell Varnish: do not look in cache, do not store this response, send it directly to origin.


```vcl
    # Never store authenticated responses in the shared edge cache.
```

Authenticated responses may contain private user data.

```vcl
    if (req.http.Authorization) {
```

Checks whether the request has an `Authorization` header.

```vcl
        call mark_pass;
```

Mark as cache bypass.

```vcl
        return (pass);
```

Bypass cache. This is a critical safety rule.


```vcl
    # A session cookie means this request is private. Do not vary on raw Cookie.
```

A `session` cookie means this request likely belongs to a logged-in user.

```vcl
    if (req.http.Cookie ~ "(^|;\\s*)session=") {
```

Checks the `Cookie` header for `session=`. The `~` means regex match.

It matches examples like:

```text
Cookie: session=abc
Cookie: foo=bar; session=abc
```

```vcl
        call mark_pass;
```

Mark as cache bypass.

```vcl
        return (pass);
```

Bypass cache. This prevents private session pages from being stored in the shared cache.


```vcl
    # The account fragment represents user-specific/private UI.
```

Comment explaining that account widgets are private.

```vcl
    if (req.url ~ "^/fragments/account($|[?])") {
```

Checks whether the URL is `/fragments/account` or starts with `/fragments/account?`.

```vcl
        call mark_pass;
```

Mark as cache bypass.

```vcl
        return (pass);
```

Bypass cache.


```vcl
    # Public cacheable requests ignore unrelated cookies instead of fragmenting cache keys.
```

For public pages, random cookies should not create different cache entries.

```vcl
    unset req.http.Cookie;
```

Removes the `Cookie` header before cache lookup and before sending to origin.

Why? If a user has random analytics cookies like this:

```text
Cookie: ga=123; theme=dark
```

we do not want separate cache entries for each unique cookie combination.

```vcl
    return (hash);
```

Tell Varnish: continue to cache lookup. This means: build a cache key and see whether we already have this response.


## Lines 81-86: `vcl_hash`

```vcl
sub vcl_hash {
```

This tells Varnish what to include in the cache key. The cache key decides whether two requests are the same cache entry.

```vcl
    hash_data(req.url);
```

Include the URL. These are different cache entries:

```text
/articles/welcome
/articles/another-story
/fragments/ad?placement=sidebar
```

```vcl
    hash_data(req.http.X-Brand);
```

Include brand. These are different cache entries:

```text
X-Brand: alpha
X-Brand: beta
```

```vcl
    hash_data(req.http.X-Normalized-Locale);
```

Include locale. These are different cache entries:

```text
en
fr-FR
es-ES
```

```vcl
    hash_data(req.http.X-Segment);
```

Include public segment. These are different cache entries:

```text
anonymous
premium
sports-fan
```


Important: notice what is not included:

```text
Cookie
Authorization
User-Agent
Accept-Language raw value
```

That is intentional. We only vary on safe, explicit dimensions.

## Lines 88-127: `vcl_backend_response`

```vcl
sub vcl_backend_response {
```

This runs after Varnish gets a response from the origin. It only runs on a cache miss or pass that goes to origin.

This is where we decide:

```text
Should Varnish store this response?
For how long?
Can it be served stale later?
```

```vcl
    # Do not cache origin errors; keep stale public objects available via grace instead.
```

We do not want to cache error pages as if they were good content.

```vcl
    if (beresp.status >= 500) {
```

If origin returns a server error, such as `500`, `502`, or `503`.

```vcl
        set beresp.ttl = 0s;
```

Set cache lifetime to zero.

```vcl
        set beresp.uncacheable = true;
```

Explicitly mark it as not cacheable.

```vcl
        return (deliver);
```

Deliver the error response to the browser, but do not store it.


```vcl
    # Private/no-store responses must not be stored by the shared cache.
```

Private responses must not be stored by the shared cache.

```vcl
    if (bereq.url ~ "^/fragments/account($|[?])" || beresp.http.Cache-Control ~ "no-store") {
```

If backend request was for account fragment, or the origin response says `Cache-Control: no-store`.

`||` means OR.

```vcl
        set beresp.ttl = 0s;
```

Do not cache it.

```vcl
        set beresp.uncacheable = true;
```

Explicitly mark uncacheable.

```vcl
        set beresp.http.X-Cache-TTL = "0s";
```

Adds a debug header saying TTL is zero.

```vcl
        set beresp.http.X-Cache-Grace = "0s";
```

Adds a debug header saying grace is zero.

```vcl
        return (deliver);
```

Deliver response but do not store it.


```vcl
    # Route-specific TTLs make full-page and fragment policies easy to compare.
```

Different URL types get different cache lifetimes.

```vcl
    if (bereq.url ~ "^/articles/") {
```

If the backend request is for an article page.

```vcl
        set beresp.ttl = 60s;
```

Cache article pages for 60 seconds.

```vcl
        set beresp.http.X-Cache-TTL = "60s";
```

Adds debug header.

```vcl
    } elseif (bereq.url ~ "^/fragments/suggested-articles($|[?])") {
```

Otherwise, if request is for suggested articles fragment.

```vcl
        set beresp.ttl = 120s;
```

Cache suggested articles for 120 seconds.

```vcl
        set beresp.http.X-Cache-TTL = "120s";
```

Adds debug header.

```vcl
    } elseif (bereq.url ~ "^/fragments/ad($|[?])") {
```

Otherwise, if request is for ad fragment.

```vcl
        set beresp.ttl = 30s;
```

Cache ads for 30 seconds.

```vcl
        set beresp.http.X-Cache-TTL = "30s";
```

Adds debug header.

```vcl
    } else {
```

If the URL does not match any known cacheable route.

```vcl
        set beresp.ttl = 0s;
```

Do not cache it.

```vcl
        set beresp.uncacheable = true;
```

Mark it uncacheable.

```vcl
        set beresp.http.X-Cache-TTL = "0s";
```

Debug header.

```vcl
        set beresp.http.X-Cache-Grace = "0s";
```

Debug header.

```vcl
        return (deliver);
```

Deliver but do not store.


```vcl
    # Grace lets Varnish serve stale public content when the origin is unhealthy.
```

Grace means: after TTL expires, Varnish may still serve the old cached object if the backend is down or unhealthy.

```vcl
    set beresp.grace = 5m;
```

Keep the object available for stale serving for 5 minutes after TTL expires.

For an article:

```text
Fresh for: 60s
Grace for: 5m after that
```

```vcl
    set beresp.http.X-Cache-Grace = "300s";
```

Adds debug header. `5m` equals `300s`.

```vcl
    return (deliver);
```

Deliver the response and store it according to the TTL/grace rules.


## Lines 129-154: `vcl_deliver`

```vcl
sub vcl_deliver {
```

This runs right before Varnish sends the response back to the browser.

This is where we add final debug headers and remove internal headers.

```vcl
    if (req.http.X-Cache-Pass == "1") {
```

If earlier we marked the request as a pass. This means it bypassed cache because of method, auth, session cookie, or account fragment.

```vcl
        set resp.http.X-Cache = "PASS";
```

Tell the browser this was a cache bypass.

```vcl
        set resp.http.X-Cache-Hits = "0";
```

Pass requests do not hit cache.

```vcl
        set resp.http.X-Cache-TTL = "0s";
```

No cache lifetime.

```vcl
        set resp.http.X-Cache-Grace = "0s";
```

No grace.

```vcl
    } elseif (obj.hits > 0) {
```

If this was served from cache and the cached object has been used before.

```vcl
        set resp.http.X-Cache = "HIT";
```

Tell the browser this was a cache hit.

```vcl
        set resp.http.X-Cache-Hits = obj.hits;
```

Expose how many times this cached object has been hit.

```vcl
    } else {
```

Otherwise, this is the first time Varnish fetched and delivered this object. Usually this means cache miss.

```vcl
        set resp.http.X-Cache = "MISS";
```

Tell the browser this was a miss.

```vcl
        set resp.http.X-Cache-Hits = "0";
```

No prior hits.


```vcl
    set resp.http.X-Cache-Key-Debug = req.http.X-Cache-Key-Debug;
```

Return the debug cache key components.

```vcl
    set resp.http.X-Brand = req.http.X-Brand;
```

Return the normalized brand used by Varnish.

```vcl
    set resp.http.X-Locale = req.http.X-Normalized-Locale;
```

Return the locale used by Varnish.

```vcl
    set resp.http.X-Segment = req.http.X-Segment;
```

Return the segment used by Varnish.

```vcl
    # Strip internal/provenance-style headers before returning to the browser.
```

The origin adds some mock internal headers. The edge removes them before the browser sees them.

```vcl
    unset resp.http.X-Origin-Provenance;
```

Remove origin provenance header.

```vcl
    unset resp.http.X-Internal-Renderer;
```

Remove internal renderer header.

```vcl
    unset resp.http.X-Varnish;
```

Remove Varnish's internal request/object ID header.

```vcl
    unset resp.http.Via;
```

Remove `Via`. In real production, be careful: some proxies keep `Via` for HTTP transparency. Here we remove it to demonstrate edge stripping.

```vcl
    unset resp.http.Age;
```

Remove `Age`. In real production you may want to keep `Age` because it tells clients how old the cached object is. Here it is stripped for a clean demo.


## Example: First Article Request

Command:

```sh
curl -i http://localhost:6081/articles/welcome
```

Flow:

```text
vcl_recv:
  normalizes brand=default, locale=en, segment=anonymous
  method is GET, no auth, no session cookie
  removes Cookie if present
  returns hash

vcl_hash:
  cache key includes:
  /articles/welcome + default + en + anonymous

cache lookup:
  object is not there yet
  MISS

origin fetch:
  Varnish asks origin for /articles/welcome

vcl_backend_response:
  URL matches /articles/
  TTL = 60s
  grace = 5m
  store object

vcl_deliver:
  returns X-Cache: MISS
```

## Example: Second Same Article Request

Command:

```sh
curl -i http://localhost:6081/articles/welcome
```

Flow:

```text
vcl_recv:
  same normalized values

vcl_hash:
  same cache key

cache lookup:
  object exists and is fresh

vcl_deliver:
  returns X-Cache: HIT
```

## Example: Authenticated Request

Command:

```sh
curl -i -H 'Authorization: Bearer test' http://localhost:6081/articles/welcome
```

Flow:

```text
vcl_recv:
  sees Authorization header
  marks request as pass
  return(pass)

cache lookup:
  skipped

origin:
  request goes directly to origin

vcl_deliver:
  returns X-Cache: PASS
```

This protects private user-specific responses from shared caching.

## Most Important Lessons

The key safety rule is:

```text
Only cache public content with explicit cache-key dimensions.
```

This VCL varies only by:

```text
URL
brand
locale
segment
```

It bypasses cache for:

```text
non-GET/HEAD
Authorization
session cookie
account fragment
origin no-store responses
```

It gives different TTLs to:

```text
articles: 60s
suggested fragments: 120s
ads: 30s
account: no cache
```

And it uses grace so Varnish can serve stale public content if the origin is down.
