import express from "express";

const app = express();
const port = process.env.PORT || 8081;

function contextFrom(req) {
  return {
    brand: req.get("X-Brand") || "default",
    locale: req.get("X-Locale") || "en",
    segment: req.get("X-Segment") || "anonymous",
    experiment: req.get("X-Experiment") || "control",
  };
}

app.get("/health", (req, res) => {
  res.json({ ok: true, service: "content-api" });
});

app.get("/content/articles/:slug", (req, res) => {
  const context = contextFrom(req);
  res.json({
    slug: req.params.slug,
    title: `${context.brand.toUpperCase()} article: ${req.params.slug}`,
    body: `Rendered for locale ${context.locale}, public segment ${context.segment}, experiment ${context.experiment}.`,
    context,
    generatedAt: new Date().toISOString(),
  });
});

app.get("/content/suggested-articles", (req, res) => {
  const context = contextFrom(req);
  const slug = req.query.slug || "welcome";
  res.json({
    slug,
    items: [
      { title: `${context.brand} follow-up for ${slug}` },
      { title: `${context.locale} regional story` },
      { title: `${context.segment} segment pick` },
    ],
    context,
    generatedAt: new Date().toISOString(),
  });
});

app.get("/content/ad", (req, res) => {
  const context = contextFrom(req);
  const placement = req.query.placement || "sidebar";
  res.json({
    placement,
    creative: `Ad for ${context.brand}/${context.locale}/${context.segment} at ${placement}`,
    context,
    generatedAt: new Date().toISOString(),
  });
});

app.listen(port, () => {
  console.log(`Content API listening on ${port}`);
});
