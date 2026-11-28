// .env.local (machine-specific, git-ignored) wins over .env; dotenv never overrides already-set vars.
require("dotenv").config({ path: require("path").join(__dirname, ".env.local") });
require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require("express");
const path = require("path");
const crypto = require("crypto");
const dl = require("./lib/downloader");
const uploader = require("./lib/uploader");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "localhost";
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || "";

// Hosted for another app (Influanto): set PARTNER_KEY and only that app can
// start downloads, through /api/partner/jobs, with its own quality cap. The
// browser then follows progress and downloads the file from here directly,
// using the job's access token. ALLOWED_ORIGINS lists the sites allowed to do that.
const PARTNER_KEY = process.env.PARTNER_KEY || "";
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
const MAX_ACTIVE_JOBS = Number(process.env.MAX_ACTIVE_JOBS) || 4;
let activeJobs = 0;

app.set("view engine", "ejs");
app.set("views", path.join(__dirname, "views"));
app.use(express.json({ limit: "16kb" }));
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.set({ "Access-Control-Allow-Origin": origin, Vary: "Origin", "Access-Control-Expose-Headers": "Content-Disposition" });
    if (req.method === "OPTIONS") {
      res.set({ "Access-Control-Allow-Methods": "GET, DELETE", "Access-Control-Allow-Headers": "Content-Type" });
      return res.sendStatus(204);
    }
  }
  next();
});
app.use(express.static(path.join(__dirname, "public")));

// ---------- Pages ----------
app.get("/", (req, res) => res.render("index", { page: "home" }));
app.get("/dashboard", (req, res) => res.render("dashboard", { page: "dashboard", googleClientId: GOOGLE_CLIENT_ID }));

// ---------- Downloader API ----------
const wrap = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((e) => {
  res.status(400).json({ error: e.message || "Something went wrong." });
});

const same = (a, b) => {
  const x = Buffer.from(String(a || "")), y = Buffer.from(String(b || ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const isPartner = (req) => !!PARTNER_KEY && same(req.get("x-partner-key"), PARTNER_KEY);
// With PARTNER_KEY set, starting downloads directly needs the key (so the quality cap can't be skipped).
const partnerOnly = (req, res, next) => (!PARTNER_KEY || isPartner(req) ? next() : res.status(401).json({ error: "Unauthorized" }));
// A job started for a partner can only be watched or fetched with its access token.
const canUse = (req, job) => !job.accessToken || isPartner(req) || same(req.query.t, job.accessToken);

app.get("/api/health", wrap(async (req, res) => {
  res.json({ ok: true, deps: await dl.checkDependencies() });
}));

app.post("/api/info", partnerOnly, wrap(async (req, res) => {
  res.json(await dl.getInfo(req.body && req.body.url));
}));

app.post("/api/jobs", partnerOnly, wrap(async (req, res) => {
  const { url, ...opts } = req.body || {};
  const job = dl.createJob(url, opts);
  res.status(201).json({ id: job.id, opts: job.opts });
}));

// Partner: POST { url, opts, maxHeight } → { id, token }. maxHeight caps video quality (e.g. 720 for free users).
app.post("/api/partner/jobs", wrap(async (req, res) => {
  if (!isPartner(req)) return res.status(401).json({ error: "Unauthorized" });
  if (activeJobs >= MAX_ACTIVE_JOBS) return res.status(503).json({ error: "The downloader is busy. Try again in a minute." });
  const { url, opts, maxHeight } = req.body || {};
  const cap = Number(maxHeight) > 0 ? Number(maxHeight) : undefined;
  const job = dl.createJob(url, opts || {}, { maxHeight: cap });
  job.accessToken = crypto.randomBytes(18).toString("hex");
  activeJobs++;
  let counted = true;
  const release = (s) => { if (counted && (s.status === "done" || s.status === "error")) { counted = false; activeJobs--; job.off("update", release); } };
  job.on("update", release);
  res.status(201).json({ id: job.id, token: job.accessToken, opts: job.opts });
}));

app.get("/api/jobs/:id/events", (req, res) => {
  const job = dl.getJob(req.params.id);
  if (!job || !canUse(req, job)) return res.status(404).end();
  res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
  res.flushHeaders();
  let last = 0;
  const send = (state, force) => {
    const now = Date.now();
    if (!force && state.status === "running" && now - last < 250) return; // throttle
    last = now;
    res.write(`data: ${JSON.stringify(state)}\n\n`);
  };
  const onUpdate = (s) => send(s, s.status !== "running");
  send(job.state, true);
  job.on("update", onUpdate);
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => { clearInterval(ping); job.off("update", onUpdate); });
});

app.get("/api/jobs/:id/file", (req, res) => {
  const job = dl.getJob(req.params.id);
  if (!job || !job.file || !canUse(req, job)) return res.status(404).send("File not found or expired.");
  res.download(job.file, path.basename(job.file));
});

app.delete("/api/jobs/:id", (req, res) => {
  const job = dl.getJob(req.params.id);
  if (job && canUse(req, job)) job.cancel();
  res.json({ ok: true });
});

// ---------- Transfer: upload a finished download to another channel ----------
// Body: { jobId, token, snippet, status, thumbnailUrl }. The token is the
// destination account's OAuth token, used for this upload only.
app.post("/api/uploads", partnerOnly, wrap(async (req, res) => {
  const { jobId, token, snippet, status, thumbnailUrl } = req.body || {};
  const job = dl.getJob(jobId);
  if (!job || !job.file) throw new Error("Download not found or expired. Try the transfer again.");
  const up = uploader.startUpload({ file: job.file, token, snippet, status, thumbnailUrl });
  res.status(201).json({ id: up.id });
}));

app.get("/api/uploads/:id", (req, res) => {
  const up = uploader.getUpload(req.params.id);
  if (!up) return res.status(404).json({ error: "Upload not found." });
  res.json(up.state);
});

const server = app.listen(PORT, HOST, async () => {
  console.log(`YoutubeUtilityManager running at http://${HOST}:${PORT}`);
  const deps = await dl.checkDependencies();
  if (!deps["yt-dlp"] || !deps.ffmpeg) {
    console.warn("⚠️  Missing dependencies:", deps, "\n   Install with: brew install yt-dlp ffmpeg");
  } else {
    console.log(`yt-dlp ${deps["yt-dlp"]} · ${deps.ffmpeg.split(" ").slice(0, 3).join(" ")}`);
  }
  if (!GOOGLE_CLIENT_ID) console.warn("ℹ️  GOOGLE_CLIENT_ID not set — dashboard sign-in disabled (see .env.example).");
});

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") {
    console.error(`❌ Port ${PORT} is already in use. Stop the other process (lsof -nP -iTCP:${PORT} -sTCP:LISTEN) or run with PORT=3001 npm start`);
    process.exit(1);
  }
  throw err;
});
