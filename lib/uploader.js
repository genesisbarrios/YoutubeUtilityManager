// Uploads a downloaded file to a YouTube channel (resumable upload), then
// optionally sets its thumbnail. Used by the dashboard's Transfer tool.
// The OAuth access token comes from the browser for this one request and is
// never stored or logged.
const fs = require("fs");
const https = require("https");
const http = require("http");
const crypto = require("crypto");
const { EventEmitter } = require("events");

// YUM_UPLOAD_API only exists for tests against a local fake
const API = process.env.YUM_UPLOAD_API || "https://www.googleapis.com/upload/youtube/v3";
const uploads = new Map();

const MIME = { ".mp4": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm", ".mkv": "video/x-matroska" };

class Upload extends EventEmitter {
  constructor() {
    super();
    this.id = crypto.randomUUID();
    this.state = { status: "queued", percent: 0, videoId: null, warning: null, error: null };
  }
  update(patch) {
    Object.assign(this.state, patch);
    this.emit("update", this.state);
  }
}

async function googleError(res) {
  const data = await res.json().catch(() => ({}));
  return (data.error && data.error.message) || `YouTube API error ${res.status}`;
}

function putFile(url, file, size, type, token, onProgress) {
  return new Promise((resolve, reject) => {
    const req = (url.startsWith("http:") ? http : https).request(url, {
      method: "PUT",
      headers: { Authorization: "Bearer " + token, "Content-Length": size, "Content-Type": type },
    }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        let data = {};
        try { data = JSON.parse(body); } catch { /* not JSON */ }
        if (res.statusCode >= 200 && res.statusCode < 300 && data.id) resolve(data);
        else reject(new Error((data.error && data.error.message) || `Upload failed (HTTP ${res.statusCode})`));
      });
    });
    req.on("error", reject);
    let sent = 0;
    const stream = fs.createReadStream(file);
    stream.on("data", (chunk) => { sent += chunk.length; onProgress(sent / size); });
    stream.on("error", (e) => { req.destroy(e); reject(e); });
    stream.pipe(req);
  });
}

async function run(up, { file, token, snippet, status, thumbnailUrl }) {
  try {
    const size = fs.statSync(file).size;
    const ext = (file.match(/\.[^.]+$/) || [""])[0].toLowerCase();
    const type = MIME[ext] || "video/*";
    up.update({ status: "uploading", percent: 0 });

    // 1. start a resumable session with the metadata
    const init = await fetch(`${API}/videos?uploadType=resumable&part=snippet,status`, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json; charset=UTF-8",
        "X-Upload-Content-Length": String(size),
        "X-Upload-Content-Type": type,
      },
      body: JSON.stringify({ snippet, status }),
    });
    if (!init.ok) throw new Error(await googleError(init));
    const location = init.headers.get("location");
    if (!location) throw new Error("YouTube didn't return an upload URL.");

    // 2. send the file
    let lastEmit = 0;
    const video = await putFile(location, file, size, type, token, (p) => {
      const now = Date.now();
      if (now - lastEmit > 300) { lastEmit = now; up.update({ percent: Math.round(p * 100) }); }
    });
    up.update({ percent: 100, videoId: video.id });

    // 3. copy the thumbnail (needs a verified destination channel; a failure isn't fatal)
    if (thumbnailUrl) {
      try {
        const img = await fetch(thumbnailUrl);
        if (!img.ok) throw new Error("couldn't fetch the original thumbnail");
        const buf = Buffer.from(await img.arrayBuffer());
        const set = await fetch(`${API}/thumbnails/set?videoId=${encodeURIComponent(video.id)}`, {
          method: "POST",
          headers: { Authorization: "Bearer " + token, "Content-Type": img.headers.get("content-type") || "image/jpeg" },
          body: buf,
        });
        if (!set.ok) throw new Error(await googleError(set));
      } catch (e) {
        up.update({ warning: "Thumbnail not copied: " + e.message });
      }
    }
    up.update({ status: "done" });
  } catch (e) {
    up.update({ status: "error", error: e.message });
  }
}

/** Start uploading `file`. Returns the Upload (poll its state). */
function startUpload(opts) {
  const { file, token, snippet, status } = opts;
  if (!file || !fs.existsSync(file)) throw new Error("The downloaded file is missing or expired.");
  if (!token || typeof token !== "string") throw new Error("Missing the destination account's sign-in.");
  if (!snippet || !snippet.title) throw new Error("Missing video details.");
  // only YouTube's own thumbnail host, so the server never fetches arbitrary URLs
  const thumbnailUrl = typeof opts.thumbnailUrl === "string" && /^https:\/\/i\d?\.ytimg\.com\//.test(opts.thumbnailUrl) ? opts.thumbnailUrl : null;
  const up = new Upload();
  uploads.set(up.id, up);
  setTimeout(() => uploads.delete(up.id), 6 * 3600 * 1000).unref();
  run(up, { file, token, snippet, status: status || { privacyStatus: "private" }, thumbnailUrl });
  return up;
}

const getUpload = (id) => uploads.get(id);

module.exports = { startUpload, getUpload };
