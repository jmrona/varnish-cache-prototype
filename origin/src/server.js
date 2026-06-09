import express from "express";

const app = express();
const port = process.env.PORT || 8080;
const contentApiUrl = process.env.CONTENT_API_URL || "http://localhost:8081";

function contextFrom(req) {
  return {
    brand: req.get("X-Brand") || "default",
    locale: req.get("X-Locale") || req.get("Accept-Language")?.split(/[;, ]/)[0] || "en",
    segment: req.get("X-Segment") || "anonymous",
    experiment: req.get("X-Experiment") || "control",
  };
}

async function fetchJson(path, req) {
  const context = contextFrom(req);
  const response = await fetch(`${contentApiUrl}${path}`, {
    headers: {
      "X-Brand": context.brand,
      "X-Locale": context.locale,
      "X-Segment": context.segment,
      "X-Experiment": context.experiment,
    },
  });

  if (!response.ok) {
    throw new Error(`Content API returned ${response.status}`);
  }

  return response.json();
}

function htmlPage({ title, body, suggested, ad, context, generatedAt }) {
  const suggestedItems = suggested.items.map((item) => `<li>${item.title}</li>`).join("");

  return `<!doctype html>
<html lang="${context.locale}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title}</title>
  </head>
  <body>
    <main>
      <p><strong>Brand:</strong> ${context.brand} | <strong>Locale:</strong> ${context.locale} | <strong>Segment:</strong> ${context.segment}</p>
      <article>
        <h1>${title}</h1>
        <p>${body}</p>
        <p><small>Origin page generated at ${generatedAt}</small></p>
      </article>
      <aside id="suggested-articles">
        <h2>Suggested articles</h2>
        <ul>${suggestedItems}</ul>
        <p><small>Suggestions generated at ${suggested.generatedAt}</small></p>
      </aside>
      <aside id="ad">
        <h2>Ad</h2>
        <p>${ad.creative}</p>
        <p><small>Ad generated at ${ad.generatedAt}</small></p>
      </aside>
      <section id="account-widget">
        <h2>Account</h2>
        <p>Placeholder only. Private account data is served by /fragments/account and is not shared-cacheable.</p>
      </section>
    </main>
  </body>
</html>`;
}

app.get("/health", (req, res) => {
  res.json({ ok: true, service: "origin" });
});

app.get("/articles/:slug", async (req, res) => {
  try {
    const slug = encodeURIComponent(req.params.slug);
    const [article, suggested, ad] = await Promise.all([
      fetchJson(`/content/articles/${slug}`, req),
      fetchJson(`/content/suggested-articles?slug=${slug}`, req),
      fetchJson("/content/ad?placement=sidebar", req),
    ]);

    const context = contextFrom(req);
    res.set({
      "Content-Type": "text/html; charset=utf-8",
      "X-Origin-Provenance": "render-pod;content-api;widget-assembly",
      "X-Internal-Renderer": "local-origin-mock",
    });
    res.send(htmlPage({ ...article, suggested, ad, context, generatedAt: new Date().toISOString() }));
  } catch (error) {
    res.status(502).set("Cache-Control", "no-store").send(`Origin render failed: ${error.message}`);
  }
});

app.get("/fragments/suggested-articles", async (req, res) => {
  try {
    const slug = encodeURIComponent(req.query.slug || "welcome");
    const suggested = await fetchJson(`/content/suggested-articles?slug=${slug}`, req);
    const items = suggested.items.map((item) => `<li>${item.title}</li>`).join("");
    res.set({
      "Content-Type": "text/html; charset=utf-8",
      "X-Origin-Provenance": "suggested-fragment;content-api",
    });
    res.send(`<section><h2>Suggested articles</h2><ul>${items}</ul><p><small>Fragment generated at ${new Date().toISOString()}</small></p></section>`);
  } catch (error) {
    res.status(502).set("Cache-Control", "no-store").send(`Suggested fragment failed: ${error.message}`);
  }
});

app.get("/fragments/ad", async (req, res) => {
  try {
    const placement = encodeURIComponent(req.query.placement || "sidebar");
    const ad = await fetchJson(`/content/ad?placement=${placement}`, req);
    res.set({
      "Content-Type": "text/html; charset=utf-8",
      "X-Origin-Provenance": "ad-fragment;content-api",
    });
    res.send(`<aside><h2>Ad: ${ad.placement}</h2><p>${ad.creative}</p><p><small>Fragment generated at ${new Date().toISOString()}</small></p></aside>`);
  } catch (error) {
    res.status(502).set("Cache-Control", "no-store").send(`Ad fragment failed: ${error.message}`);
  }
});

app.get("/fragments/account", (req, res) => {
  res.set({
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store, private",
  });
  res.send(`<section><h2>Account</h2><p>Private account widget generated at ${new Date().toISOString()}</p></section>`);
});

app.listen(port, () => {
  console.log(`Origin listening on ${port}, using Content API at ${contentApiUrl}`);
});
