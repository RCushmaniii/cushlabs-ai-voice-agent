/**
 * Private demo links: the roofing page with a prospect's own company name.
 *
 * /demo/<code> is the same page as /roofing. public/js/roofing.js sees the code,
 * asks here which company it belongs to, and Mike answers as that company, on
 * the practice calendar. Companies are kept in the database, because this
 * repository is public. Make, list and stop links with scripts/prospect-demo.js.
 */

const path = require("node:path");
const express = require("express");
const { perIpLimiter } = require("../services/rate-limit");
const { prospectDemos } = require("../services/db");

const CODE = /^[a-z0-9]{12}$/;
const router = express.Router();

router.get("/demo/:code", (req, res) => {
  res.setHeader("X-Robots-Tag", "noindex, nofollow");
  res.setHeader("Referrer-Policy", "no-referrer"); // the link is private
  res.sendFile(path.join(__dirname, "..", "public", "roofing.html"));
});

router.get(
  "/api/demo/:code",
  perIpLimiter({ name: "demo", windowSec: 60, max: 20 }),
  async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const demo = CODE.test(req.params.code)
        ? await prospectDemos.open(req.params.code)
        : null;
      if (!demo) return res.status(404).json({ error: "No such demo" });
      return res.json(demo);
    } catch (err) {
      console.error("[Demo] Could not look up a link:", err.message);
      return res.status(503).json({ error: "Not available right now" });
    }
  },
);

module.exports = router;
