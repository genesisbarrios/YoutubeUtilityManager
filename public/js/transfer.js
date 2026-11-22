// Transfer & Duplicate: copy videos to another connected channel (download →
// re-upload with the same details). Transfer then deletes the original once the
// copy has processed; Duplicate keeps it. Depends on window.YUM (dashboard.js).

const DAILY_LIMIT = 3; // about half of what YouTube's default API quota allows (1,600 units per upload)

/** Today's date in Pacific time, when YouTube's API quota resets. */
function quotaDay(now = new Date()) {
  return now.toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" });
}

/** Snippet/status for the copy: same details, minus anything YouTube won't accept on insert. */
function copyDetails(src, privacy) {
  const s = src.snippet, st = src.status || {};
  const snippet = { title: s.title, description: s.description || "", categoryId: s.categoryId };
  if (s.tags && s.tags.length) snippet.tags = s.tags;
  if (s.defaultLanguage) snippet.defaultLanguage = s.defaultLanguage;
  if (s.defaultAudioLanguage) snippet.defaultAudioLanguage = s.defaultAudioLanguage;
  const status = {
    privacyStatus: privacy === "same" ? (st.privacyStatus || "private") : privacy,
    selfDeclaredMadeForKids: !!st.madeForKids,
  };
  if (st.license) status.license = st.license;
  if (typeof st.embeddable === "boolean") status.embeddable = st.embeddable;
  if (typeof st.publicStatsViewable === "boolean") status.publicStatsViewable = st.publicStatsViewable;
  const t = s.thumbnails || {};
  const thumb = (t.maxres || t.standard || t.high || t.medium || t.default || {}).url || null;
  return { snippet, status, thumb };
}

if (typeof module !== "undefined") module.exports = { quotaDay, copyDetails, DAILY_LIMIT };

if (typeof document !== "undefined") (function () {
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const LOG_KEY = "yum_transfer_log";
  const videos = new Map(); // id -> { id, title, thumb, privacy }
  const order = [];
  const selected = new Set();
  let loadedFor = null, busy = false;

  document.querySelectorAll(".tf-limit").forEach((el) => (el.textContent = DAILY_LIMIT));

  // ---------- daily limit ----------
  function usedToday() {
    try {
      const log = JSON.parse(localStorage.getItem(LOG_KEY) || "{}");
      return log.day === quotaDay() ? Number(log.count) || 0 : 0;
    } catch { return 0; }
  }
  function countOne() {
    try { localStorage.setItem(LOG_KEY, JSON.stringify({ day: quotaDay(), count: usedToday() + 1 })); } catch { /* ignore */ }
  }
  const remaining = () => Math.max(0, DAILY_LIMIT - usedToday());

  function renderQuota() {
    const left = remaining();
    $("tfQuota").textContent = left
      ? `${usedToday()} of ${DAILY_LIMIT} used today · you can copy ${left} more video${left === 1 ? "" : "s"} today.`
      : `You've used all ${DAILY_LIMIT} for today. More tomorrow (midnight Pacific time).`;
    const can = !busy && left > 0 && selected.size > 0 && fromAcct() && toAcct() && fromAcct().id !== toAcct().id;
    $("tfTransferBtn").disabled = !can;
    $("tfDuplicateBtn").disabled = !can;
    $("tfTransferBtn").textContent = `Transfer ${selected.size || ""} selected`.replace("  ", " ");
    $("tfDuplicateBtn").textContent = `Duplicate ${selected.size || ""} selected`.replace("  ", " ");
  }

  // ---------- accounts ----------
  const accts = () => YUM.accounts();
  const fromAcct = () => accts().find((a) => a.id === $("tfFrom").value);
  const toAcct = () => accts().find((a) => a.id === $("tfTo").value);

  function renderAccounts() {
    const list = accts();
    const keepFrom = $("tfFrom").value, keepTo = $("tfTo").value;
    for (const sel of [$("tfFrom"), $("tfTo")]) {
      sel.innerHTML = "";
      for (const a of list) {
        const o = document.createElement("option");
        o.value = a.id;
        o.textContent = a.title + (a.primary ? " (signed in)" : "");
        sel.appendChild(o);
      }
    }
    if (list.some((a) => a.id === keepFrom)) $("tfFrom").value = keepFrom;
    const firstOther = list.find((a) => a.id !== $("tfFrom").value);
    $("tfTo").value = list.some((a) => a.id === keepTo) && keepTo !== $("tfFrom").value ? keepTo : firstOther ? firstOther.id : "";
    const ul = $("tfAccounts");
    ul.innerHTML = "";
    for (const a of list) {
      const li = document.createElement("li");
      li.innerHTML = '<img alt=""><span></span>';
      li.querySelector("img").src = a.avatar || "";
      li.querySelector("span").textContent = a.title + (a.primary ? " · signed in" : "");
      if (!a.primary) {
        const b = document.createElement("button");
        b.type = "button"; b.title = "Disconnect"; b.textContent = "✕";
        b.onclick = () => YUM.disconnect(a.id);
        li.appendChild(b);
      }
      ul.appendChild(li);
    }
    $("tfAcctMsg").textContent = list.length < 2 ? "Connect the other channel to move videos between them." : "";
    if (fromAcct() && fromAcct().id !== loadedFor) loadVideos();
    renderQuota();
  }

  $("tfConnect").addEventListener("click", async () => {
    $("tfAcctMsg").textContent = "Choose the Google account in the window that opens…";
    try {
      const a = await YUM.connectAccount();
      $("tfAcctMsg").textContent = `Connected ${a.title}.`;
    } catch (e) {
      $("tfAcctMsg").textContent = e.message;
    }
  });
  $("tfFrom").addEventListener("change", () => { selected.clear(); renderAccounts(); });
  $("tfTo").addEventListener("change", renderQuota);
  document.addEventListener("yum:accounts", renderAccounts);

  // ---------- videos of the "from" channel ----------
  async function loadVideos() {
    const a = fromAcct();
    if (!a) return;
    loadedFor = a.id;
    videos.clear(); order.length = 0; selected.clear();
    $("tfList").innerHTML = "";
    $("tfCount").textContent = `Loading ${a.title}'s videos…`;
    try {
      let pageToken;
      do {
        const params = { part: "contentDetails", playlistId: a.uploads, maxResults: "50" };
        if (pageToken) params.pageToken = pageToken;
        const page = await YUM.yt("playlistItems", { params, token: a.token });
        const ids = (page.items || []).map((i) => i.contentDetails.videoId);
        if (ids.length) {
          const data = await YUM.yt("videos", { params: { part: "snippet,status", id: ids.join(","), maxResults: "50" }, token: a.token });
          for (const v of data.items || []) {
            if (!videos.has(v.id)) order.push(v.id);
            videos.set(v.id, { id: v.id, title: v.snippet.title, thumb: (v.snippet.thumbnails.medium || v.snippet.thumbnails.default || {}).url, privacy: v.status && v.status.privacyStatus });
          }
        }
        pageToken = page.nextPageToken;
      } while (pageToken && loadedFor === a.id);
    } catch (e) {
      $("tfCount").textContent = "Couldn't load videos: " + e.message;
      return;
    }
    renderVideos();
  }

  function renderVideos() {
    const q = $("tfSearch").value.trim().toLowerCase();
    const list = $("tfList");
    list.innerHTML = "";
    const visible = order.filter((id) => !q || videos.get(id).title.toLowerCase().includes(q));
    for (const id of visible) {
      const v = videos.get(id);
      const li = document.createElement("li");
      li.dataset.id = id;
      const priv = v.privacy === "private";
      if (priv) li.classList.add("disabled");
      li.innerHTML = '<input type="checkbox"><img alt="" loading="lazy"><div><strong></strong><small></small></div>';
      const cb = li.querySelector("input");
      cb.checked = selected.has(id);
      cb.disabled = priv;
      li.querySelector("img").src = v.thumb || "";
      li.querySelector("strong").textContent = v.title;
      li.querySelector("small").textContent = priv ? "Private: make it unlisted to move it" : v.privacy;
      list.appendChild(li);
    }
    if (!visible.length) list.innerHTML = '<li class="empty">' + (order.length ? "No videos match that filter." : "No videos found.") + "</li>";
    $("tfCount").textContent = `${selected.size} selected (up to ${remaining()} today) · ${order.length} videos`;
    renderQuota();
  }

  $("tfList").addEventListener("click", (e) => {
    const li = e.target.closest("li[data-id]");
    if (!li || li.classList.contains("disabled") || busy) return;
    const id = li.dataset.id;
    if (selected.has(id)) selected.delete(id);
    else if (selected.size >= remaining()) { feedback(`You can copy ${remaining()} more video${remaining() === 1 ? "" : "s"} today.`, "danger"); }
    else selected.add(id);
    renderVideos();
  });
  $("tfSearch").addEventListener("input", renderVideos);
  $("tfReload").addEventListener("click", () => { loadedFor = null; loadVideos(); });

  function feedback(msg, kind) {
    $("tfFeedback").textContent = msg;
    $("tfFeedback").className = "alert " + (kind || "");
    $("tfFeedback").hidden = !msg;
  }

  // ---------- copy one video ----------
  function watchJob(id, onState) {
    return new Promise((resolve) => {
      const es = new EventSource("/api/jobs/" + id + "/events");
      es.onmessage = (ev) => {
        const s = JSON.parse(ev.data);
        onState(s);
        if (s.status === "done" || s.status === "error") { es.close(); resolve(s); }
      };
      es.onerror = () => { es.close(); resolve({ status: "error", error: "Lost connection to the downloader." }); };
    });
  }

  async function waitForUpload(id, onState) {
    for (;;) {
      await sleep(1500);
      const res = await fetch("/api/uploads/" + id);
      const s = await res.json();
      if (!res.ok) throw new Error(s.error || "Upload lost");
      onState(s);
      if (s.status === "done") return s;
      if (s.status === "error") throw new Error(s.error);
    }
  }

  /** Wait until YouTube has processed the copy (so it's safe to delete the original). */
  async function waitProcessed(videoId, token, onTick) {
    const until = Date.now() + 30 * 60 * 1000;
    while (Date.now() < until) {
      const data = await YUM.yt("videos", { params: { part: "status,processingDetails", id: videoId }, token });
      const v = data.items && data.items[0];
      const st = v && v.status && v.status.uploadStatus;
      if (st === "processed") return true;
      if (st === "failed" || st === "rejected" || st === "deleted") throw new Error(`YouTube ${st} the copy (${(v.status.failureReason || v.status.rejectionReason || "").toString()})`);
      onTick();
      await sleep(15000);
    }
    return false;
  }

  async function copyVideo(id, from, to, { remove, privacy, thumb }, setStatus) {
    // 1. fresh details from the source
    const data = await YUM.yt("videos", { params: { part: "snippet,status", id }, token: from.token });
    const src = data.items && data.items[0];
    if (!src) throw new Error("Video not found on " + from.title);
    const details = copyDetails(src, privacy);

    // 2. download
    setStatus("Downloading…");
    const res = await fetch("/api/jobs", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "https://www.youtube.com/watch?v=" + id, mode: "video", height: "best", container: "mp4", encoding: "original" }),
    });
    const job = await res.json();
    if (!res.ok) throw new Error(job.error || "Couldn't start the download");
    const dl = await watchJob(job.id, (s) => s.status === "running" && setStatus(`Downloading ${Math.floor(s.percent || 0)}%`));
    if (dl.status !== "done") throw new Error(dl.error || "Download failed");

    // 3. upload to the destination (counts against today's limit from here)
    countOne();
    setStatus("Uploading 0%");
    const up = await fetch("/api/uploads", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jobId: job.id, token: to.token, snippet: details.snippet, status: details.status, thumbnailUrl: thumb ? details.thumb : null }),
    });
    const upJob = await up.json();
    if (!up.ok) throw new Error(upJob.error || "Couldn't start the upload");
    const done = await waitForUpload(upJob.id, (s) => s.status === "uploading" && setStatus(`Uploading ${s.percent}%`));
    const newId = done.videoId;

    // 4. transfer only: delete the original once the copy has processed
    if (remove) {
      setStatus("Processing the copy…");
      let dots = 0;
      const ok = await waitProcessed(newId, to.token, () => setStatus("Processing the copy" + ".".repeat((dots = (dots % 3) + 1))));
      if (!ok) return { newId, warning: (done.warning ? done.warning + " · " : "") + "Copy still processing after 30 min, so the original was kept." };
      await YUM.yt("videos", { method: "DELETE", params: { id }, token: from.token });
      return { newId, deleted: true, warning: done.warning };
    }
    return { newId, warning: done.warning };
  }

  async function run(remove) {
    const from = fromAcct(), to = toAcct();
    const ids = [...selected].slice(0, remaining());
    if (!from || !to || from.id === to.id) return feedback("Choose two different channels.", "danger");
    if (!ids.length) return feedback("Select at least one video.", "danger");
    const verb = remove ? "Transfer" : "Duplicate";
    const msg = remove
      ? `Transfer ${ids.length} video(s) from ${from.title} to ${to.title}?\n\nEach original is DELETED from ${from.title} as soon as its copy finishes processing. Views, likes and comments don't move. This can't be undone.`
      : `Duplicate ${ids.length} video(s) from ${from.title} to ${to.title}? The originals stay where they are.`;
    if (!confirm(msg)) return;

    busy = true;
    renderQuota();
    feedback("");
    const list = $("tfProgress");
    list.innerHTML = "";
    list.hidden = false;
    const rows = new Map(ids.map((id) => {
      const li = document.createElement("li");
      li.innerHTML = '<span></span><div><strong></strong><p></p></div><span class="status">Waiting</span>';
      li.querySelector("strong").textContent = videos.get(id).title;
      list.appendChild(li);
      return [id, li];
    }));
    let ok = 0, fail = 0;
    for (const id of ids) {
      const li = rows.get(id), status = li.querySelector(".status"), note = li.querySelector("p");
      try {
        const r = await copyVideo(id, from, to, { remove, privacy: $("tfPrivacy").value, thumb: $("tfThumb").checked }, (t) => (status.textContent = t));
        status.textContent = "";
        const a = document.createElement("a");
        a.href = "https://studio.youtube.com/video/" + r.newId + "/edit";
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = r.deleted ? "✓ Moved · open copy" : "✓ Copied · open copy";
        status.appendChild(a);
        if (r.warning) note.textContent = r.warning;
        li.classList.add("sent");
        if (r.deleted) { videos.delete(id); order.splice(order.indexOf(id), 1); }
        ok++;
      } catch (e) {
        status.textContent = "✕ " + e.message;
        li.classList.add("failed");
        fail++;
        if (/quota/i.test(e.message)) { feedback("YouTube API quota exceeded. Stopped early; try again tomorrow.", "danger"); break; }
      }
      selected.delete(id);
    }
    busy = false;
    feedback(`${verb}: ${ok} done` + (fail ? ` · ${fail} failed` : ""), fail ? "danger" : "success");
    renderVideos();
  }

  $("tfTransferBtn").addEventListener("click", () => run(true));
  $("tfDuplicateBtn").addEventListener("click", () => run(false));

  // warn before closing the tab mid-transfer
  window.addEventListener("beforeunload", (e) => { if (busy) { e.preventDefault(); e.returnValue = ""; } });

  const maybeInit = () => { if (location.hash === "#transfer" && YUM.me()) renderAccounts(); };
  document.addEventListener("yum:tool", maybeInit);
  document.addEventListener("yum:signedin", maybeInit);
})();
