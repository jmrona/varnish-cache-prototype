vcl 4.1;

import std;

backend default {
    .host = "origin";
    .port = "8080";
    .connect_timeout = 2s;
    .first_byte_timeout = 5s;
    .between_bytes_timeout = 2s;
    .probe = {
        .url = "/health";
        .interval = 2s;
        .timeout = 1s;
        .window = 3;
        .threshold = 2;
    }
}

sub normalise_context {
    # Keep cache variants intentional: brand, locale, and public segment only.
    if (!req.http.X-Brand) {
        set req.http.X-Brand = "default";
    }

    if (req.http.X-Locale) {
        set req.http.X-Normalized-Locale = regsub(req.http.X-Locale, "^([^,; ]+).*$", "\1");
    } elseif (req.http.Accept-Language) {
        set req.http.X-Normalized-Locale = regsub(req.http.Accept-Language, "^([^,; ]+).*$", "\1");
    } else {
        set req.http.X-Normalized-Locale = "en";
    }

    if (!req.http.X-Segment) {
        set req.http.X-Segment = "anonymous";
    }

    set req.http.X-Cache-Key-Debug = req.url
        + "|brand=" + req.http.X-Brand
        + "|locale=" + req.http.X-Normalized-Locale
        + "|segment=" + req.http.X-Segment;
}

sub mark_pass {
    set req.http.X-Cache-Pass = "1";
}

sub vcl_recv {
    call normalise_context;

    # Only GET and HEAD are shared-cache candidates.
    if (req.method != "GET" && req.method != "HEAD") {
        call mark_pass;
        return (pass);
    }

    # Never store authenticated responses in the shared edge cache.
    if (req.http.Authorization) {
        call mark_pass;
        return (pass);
    }

    # A session cookie means this request is private. Do not vary on raw Cookie.
    if (req.http.Cookie ~ "(^|;\\s*)session=") {
        call mark_pass;
        return (pass);
    }

    # The account fragment represents user-specific/private UI.
    if (req.url ~ "^/fragments/account($|[?])") {
        call mark_pass;
        return (pass);
    }

    # Public cacheable requests ignore unrelated cookies instead of fragmenting cache keys.
    unset req.http.Cookie;

    return (hash);
}

sub vcl_hash {
    hash_data(req.url);
    hash_data(req.http.X-Brand);
    hash_data(req.http.X-Normalized-Locale);
    hash_data(req.http.X-Segment);
}

sub vcl_backend_response {
    # Do not cache origin errors; keep stale public objects available via grace instead.
    if (beresp.status >= 500) {
        set beresp.ttl = 0s;
        set beresp.uncacheable = true;
        return (deliver);
    }

    # Private/no-store responses must not be stored by the shared cache.
    if (bereq.url ~ "^/fragments/account($|[?])" || beresp.http.Cache-Control ~ "no-store") {
        set beresp.ttl = 0s;
        set beresp.uncacheable = true;
        set beresp.http.X-Cache-TTL = "0s";
        set beresp.http.X-Cache-Grace = "0s";
        return (deliver);
    }

    # Route-specific TTLs make full-page and fragment policies easy to compare.
    if (bereq.url ~ "^/articles/") {
        set beresp.ttl = 60s;
        set beresp.http.X-Cache-TTL = "60s";
    } elseif (bereq.url ~ "^/fragments/suggested-articles($|[?])") {
        set beresp.ttl = 120s;
        set beresp.http.X-Cache-TTL = "120s";
    } elseif (bereq.url ~ "^/fragments/ad($|[?])") {
        set beresp.ttl = 30s;
        set beresp.http.X-Cache-TTL = "30s";
    } else {
        set beresp.ttl = 0s;
        set beresp.uncacheable = true;
        set beresp.http.X-Cache-TTL = "0s";
        set beresp.http.X-Cache-Grace = "0s";
        return (deliver);
    }

    # Grace lets Varnish serve stale public content when the origin is unhealthy.
    set beresp.grace = 5m;
    set beresp.http.X-Cache-Grace = "300s";
    return (deliver);
}

sub vcl_deliver {
    if (req.http.X-Cache-Pass == "1") {
        set resp.http.X-Cache = "PASS";
        set resp.http.X-Cache-Hits = "0";
        set resp.http.X-Cache-TTL = "0s";
        set resp.http.X-Cache-Grace = "0s";
    } elseif (obj.hits > 0) {
        set resp.http.X-Cache = "HIT";
        set resp.http.X-Cache-Hits = obj.hits;
    } else {
        set resp.http.X-Cache = "MISS";
        set resp.http.X-Cache-Hits = "0";
    }

    set resp.http.X-Cache-Key-Debug = req.http.X-Cache-Key-Debug;
    set resp.http.X-Brand = req.http.X-Brand;
    set resp.http.X-Locale = req.http.X-Normalized-Locale;
    set resp.http.X-Segment = req.http.X-Segment;

    # Strip internal/provenance-style headers before returning to the browser.
    unset resp.http.X-Origin-Provenance;
    unset resp.http.X-Internal-Renderer;
    unset resp.http.X-Varnish;
    unset resp.http.Via;
    unset resp.http.Age;
}
