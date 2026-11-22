// Bulk Actions (dashboard tool): a paginated, searchable, filterable list of all
// the channel's videos; select any or all, then download them, edit their
// captions (descriptions) or reply to their comments. Depends on window.YUM
// from dashboard.js.
(function () {
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const videos = new Map(); // id -> { id, title, description, thumb, published, privacy, duration, views, comments }
  const order = [];          // ids as loaded (newest first)
  const selected = new Set();
  let loadedFor = null, loading = false, page = 0, filtered = [], action = "download", threads = [];

  // ---------- Load every upload ----------
  async function loadVideos(force) {
    const me = YUM.me();
    if (!me || loading || (!force && loadedFor === me.id)) return;
    if (!me.uploads) { $("bkCount").textContent = "No uploads playlist found for this channel."; return; }
    loading = true;
    videos.clear(); order.length = 0; selected.clear(); page = 0;
    $("bkCount").textContent = "Loading your videos…";
    $("bkList").innerHTML = "";
    try {
      let pageToken;
      do {
        const params = { part: "contentDetails", playlistId: me.uploads, maxResults: "50" };
        if (pageToken) params.pageToken = pageToken;
        const res = await YUM.yt("playlistItems", { params });
        await fetchDetails((res.items || []).map((i) => i.contentDetails.videoId));
        $("bkCount").textContent = `Loading your videos… ${order.length}`;
        pageToken = res.nextPageToken;
      } while (pageToken);
      loadedFor = me.id;
    } catch (err) {
      feedback("Couldn't load videos: " + err.message, "danger");
    } finally {
      loading = false;
      render();
    }
  }

  async function fetchDetails(ids) {
    if (!ids.length) return;
    const data = await YUM.yt("videos", { params: { part: "snippet,status,contentDetails,statistics", id: ids.join(","), maxResults: "50" } });
    for (const v of data.items || []) {
      if (!videos.has(v.id)) order.push(v.id);
      const st = v.statistics || {};
      videos.set(v.id, {
        id: v.id,
        title: v.snippet.title,
        description: v.snippet.description || "",
        thumb: (v.snippet.thumbnails.medium || v.snippet.thumbnails.default || {}).url,
        published: v.snippet.publishedAt,
        privacy: v.status && v.status.privacyStatus,
        duration: isoDuration(v.contentDetails && v.contentDetails.duration),
        views: Number(st.viewCount) || 0,
        comments: Number(st.commentCount) || 0,
      });
    }
  }

  function isoDuration(s) {
    const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(s || "");
    return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : 0;
  }
  const fmtDur = (t) => { const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(s).padStart(2, "0"); };
  const fmtNum = (n) => new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 }).format(n);

  // ---------- Search / filter / sort / paginate ----------
  function applyFilters() {
    const q = $("bkSearch").value.trim().toLowerCase();
    const privacy = $("bkPrivacy").value;
    const from = $("bkFrom").value ? new Date($("bkFrom").value + "T00:00:00").getTime() : null;
    const to = $("bkTo").value ? new Date($("bkTo").value + "T23:59:59").getTime() : null;
    filtered = order.filter((id) => {
      const v = videos.get(id);
      const t = new Date(v.published).getTime();
      return (!q || v.title.toLowerCase().includes(q) || v.description.toLowerCase().includes(q)) &&
        (!privacy || v.privacy === privacy) && (from === null || t >= from) && (to === null || t <= to);
    });
    const sort = $("bkSort").value;
    const by = {
      newest: (a, b) => new Date(b.published) - new Date(a.published),
      oldest: (a, b) => new Date(a.published) - new Date(b.published),
      views: (a, b) => b.views - a.views,
      comments: (a, b) => b.comments - a.comments,
      title: (a, b) => a.title.localeCompare(b.title),
    }[sort];
    filtered.sort((a, b) => by(videos.get(a), videos.get(b)));
  }

  function render() {
    applyFilters();
    const size = Number($("bkPageSize").value);
    const pages = Math.max(1, Math.ceil(filtered.length / size));
    page = Math.min(page, pages - 1);
    const pageIds = filtered.slice(page * size, page * size + size);
    const list = $("bkList");
    list.innerHTML = "";
    for (const id of pageIds) {
      const v = videos.get(id);
      const li = document.createElement("li");
      li.dataset.id = id;
      li.innerHTML = '<input type="checkbox"><img alt="" loading="lazy"><div><strong></strong><small></small></div>';
      li.querySelector("input").checked = selected.has(id);
      li.querySelector("img").src = v.thumb || "";
      li.querySelector("strong").textContent = v.title;
      li.querySelector("small").textContent = [
        new Date(v.published).toLocaleDateString(), fmtDur(v.duration), fmtNum(v.views) + " views",
        fmtNum(v.comments) + " comments", v.privacy !== "public" ? v.privacy : "",
      ].filter(Boolean).join(" · ");
      list.appendChild(li);
    }
    if (!pageIds.length && !loading) list.innerHTML = '<li class="empty">' + (order.length ? "No videos match these filters." : "No videos found.") + "</li>";

    $("bkPageAll").checked = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
    $("bkPageAll").dataset.ids = JSON.stringify(pageIds);
    const filteredCount = filtered.length;
    $("bkCount").textContent = loading ? `Loading your videos… ${order.length}` : `${filteredCount} of ${order.length} videos`;
    $("bkPageInfo").textContent = `Page ${page + 1} of ${pages}`;
    $("bkPrev").disabled = page === 0;
    $("bkNext").disabled = page >= pages - 1;

    const allMatching = filteredCount > 0 && filtered.every((id) => selected.has(id));
    $("bkSelectMatching").hidden = !filteredCount || allMatching;
    $("bkSelectMatching").textContent = `Select all ${filteredCount} matching`;
    $("bkClear").hidden = !selected.size;
    $("bkSelected").textContent = `${selected.size} selected`;
  }

  $("bkList").addEventListener("click", (e) => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    const cb = li.querySelector("input");
    if (e.target !== cb) cb.checked = !cb.checked;
    cb.checked ? selected.add(li.dataset.id) : selected.delete(li.dataset.id);
    render();
  });
  $("bkPageAll").addEventListener("change", (e) => {
    JSON.parse(e.target.dataset.ids || "[]").forEach((id) => (e.target.checked ? selected.add(id) : selected.delete(id)));
    render();
  });
  $("bkSelectMatching").addEventListener("click", () => { filtered.forEach((id) => selected.add(id)); render(); });
  $("bkClear").addEventListener("click", () => { selected.clear(); render(); });
  $("bkPrev").addEventListener("click", () => { page--; render(); });
  $("bkNext").addEventListener("click", () => { page++; render(); });
  ["bkSearch", "bkPrivacy", "bkSort", "bkFrom", "bkTo", "bkPageSize"].forEach((id) =>
    $(id).addEventListener(id === "bkSearch" ? "input" : "change", () => { page = 0; render(); }));
  $("bkReload").addEventListener("click", () => loadVideos(true));

  // ---------- Actions ----------
  function feedback(msg, kind) {
    const el = $("bkFeedback");
    el.textContent = msg;
    el.className = "alert " + (kind || "");
    el.hidden = !msg;
  }
  const chosen = () => order.filter((id) => selected.has(id));

  document.querySelectorAll("#bkActions .tab").forEach((tab) => tab.addEventListener("click", () => {
    action = tab.dataset.action;
    document.querySelectorAll("#bkActions .tab").forEach((t) => t.classList.toggle("active", t === tab));
    document.querySelectorAll("[data-action-panel]").forEach((p) => { p.hidden = p.dataset.actionPanel !== action; });
    feedback("");
  }));

  // Download: one job at a time through the server's downloader
  $("bkMode").addEventListener("change", () => {
    document.querySelectorAll("[data-for-mode]").forEach((el) => { el.hidden = el.dataset.forMode !== $("bkMode").value; });
  });

  function watchJob(id, onState) {
    return new Promise((resolve) => {
      const es = new EventSource("/api/jobs/" + id + "/events");
      es.onmessage = (ev) => {
        const s = JSON.parse(ev.data);
        onState(s);
        if (s.status === "done" || s.status === "error") { es.close(); resolve(s); }
      };
    });
  }

  $("bkDownloadBtn").addEventListener("click", async () => {
    const ids = chosen();
    if (!ids.length) return feedback("Select at least one video.", "danger");
    const mode = $("bkMode").value;
    const opts = mode === "video"
      ? { mode, height: $("bkQuality").value, container: $("bkContainer").value, encoding: "original" }
      : { mode, audioFormat: $("bkAudio").value, audioBitrate: "320" };
    const list = $("bkDownloads");
    list.innerHTML = "";
    list.hidden = false;
    const rows = new Map(ids.map((id) => {
      const li = document.createElement("li");
      li.innerHTML = '<span></span><div><strong></strong><p></p></div><span class="status">Waiting</span>';
      li.querySelector("strong").textContent = videos.get(id).title;
      list.appendChild(li);
      return [id, li];
    }));
    $("bkDownloadBtn").disabled = true;
    let ok = 0, fail = 0;
    for (const id of ids) {
      const li = rows.get(id), status = li.querySelector(".status");
      if (videos.get(id).privacy === "private") { status.textContent = "✕ Private"; li.classList.add("failed"); fail++; continue; }
      try {
        const res = await fetch("/api/jobs", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: "https://www.youtube.com/watch?v=" + id, ...opts }),
        });
        const job = await res.json();
        if (!res.ok) throw new Error(job.error || "Couldn't start the download");
        const final = await watchJob(job.id, (s) => {
          status.textContent = s.status === "running" ? Math.floor(s.percent || 0) + "%" : s.stage || s.status;
        });
        if (final.status !== "done") throw new Error(final.error || "Failed");
        const a = document.createElement("a");
        a.href = "/api/jobs/" + job.id + "/file";
        a.textContent = "✓ Save again";
        status.textContent = "";
        status.appendChild(a);
        li.classList.add("sent");
        a.click(); // save the file now
        ok++;
      } catch (err) {
        status.textContent = "✕ " + err.message; li.classList.add("failed"); fail++;
      }
      feedback(`Downloaded ${ok} / ${ids.length}` + (fail ? ` · ${fail} failed` : ""), fail ? "danger" : "success");
      await sleep(600);
    }
    $("bkDownloadBtn").disabled = false;
  });

  // Edit captions: hand the selection to the Mass Description Editor
  $("bkCaptionsBtn").addEventListener("click", () => {
    const ids = chosen();
    if (!ids.length) return feedback("Select at least one video.", "danger");
    YUM.editDescriptions(ids);
  });

  // Edit tags: hand the selection to the Metadata tool
  $("bkTagsBtn").addEventListener("click", () => {
    const ids = chosen();
    if (!ids.length) return feedback("Select at least one video.", "danger");
    YUM.editTags(ids);
  });

  // Reply to comments across all selected videos
  $("bkFindBtn").addEventListener("click", async () => {
    const ids = chosen();
    if (!ids.length) return feedback("Select at least one video.", "danger");
    const keyword = $("bkKeyword").value.trim().toLowerCase();
    const max = Number($("bkMaxPer").value);
    const skipReplied = $("bkSkipReplied").checked;
    const me = YUM.me();
    feedback("");
    $("bkFindBtn").disabled = true;
    threads = [];
    let scanned = 0;
    try {
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i];
        $("bkFindBtn").textContent = `Scanning ${i + 1} / ${ids.length}…`;
        if (!videos.get(id).comments) continue;
        let pageToken, got = [];
        try {
          do {
            const params = { part: "snippet,replies", videoId: id, maxResults: "100", textFormat: "plainText" };
            if (pageToken) params.pageToken = pageToken;
            const data = await YUM.yt("commentThreads", { params });
            got.push(...(data.items || []));
            pageToken = data.nextPageToken;
          } while (pageToken && got.length < max);
        } catch (err) {
          if (/disabled comments/i.test(err.message)) continue; // comments turned off on this video
          throw err;
        }
        scanned += Math.min(got.length, max);
        for (const t of got.slice(0, max)) {
          const s = t.snippet;
          if (!s.canReply) continue;
          if (keyword && !s.topLevelComment.snippet.textOriginal.toLowerCase().includes(keyword)) continue;
          if (skipReplied && me && ((t.replies && t.replies.comments) || []).some((r) => r.snippet.authorChannelId && r.snippet.authorChannelId.value === me.id)) continue;
          threads.push({ thread: t, videoId: id });
        }
      }
      renderComments(scanned);
    } catch (err) {
      feedback(err.message, "danger");
    } finally {
      $("bkFindBtn").disabled = false;
      $("bkFindBtn").textContent = "Find comments on selected";
    }
  });

  function renderComments(scanned) {
    const list = $("bkComments");
    list.innerHTML = "";
    threads.forEach(({ thread, videoId }, i) => {
      const c = thread.snippet.topLevelComment.snippet;
      const li = document.createElement("li");
      li.dataset.i = i;
      li.innerHTML = '<label class="check"><input type="checkbox" checked></label><div><strong></strong><p></p><small class="muted"></small></div><span class="status"></span>';
      li.querySelector("strong").textContent = c.authorDisplayName;
      li.querySelector("p").textContent = c.textOriginal;
      li.querySelector("small").textContent = "on " + videos.get(videoId).title;
      list.appendChild(li);
    });
    $("bkCommentCount").textContent = `${threads.length} matching of ${scanned} scanned`;
    $("bkCommentsAll").checked = true;
    $("bkCommentsBox").hidden = false;
    if (!threads.length) feedback("No matching comments found.", "");
  }

  $("bkCommentsAll").addEventListener("change", (e) => {
    $("bkComments").querySelectorAll("input[type=checkbox]").forEach((c) => { c.checked = e.target.checked; });
  });

  $("bkReplyBtn").addEventListener("click", async () => {
    const text = $("bkReplyText").value.trim();
    if (!text) return feedback("Reply text is empty.", "danger");
    const rows = [...$("bkComments").children].filter((li) => li.querySelector("input").checked && !li.classList.contains("sent"));
    if (!rows.length) return feedback("No comments selected.", "danger");
    const me = YUM.me();
    if (!confirm(`Reply to ${rows.length} comment(s) as ${me ? me.title : "you"}?`)) return;
    $("bkReplyBtn").disabled = true;
    let ok = 0, fail = 0;
    for (const li of rows) {
      const { thread } = threads[Number(li.dataset.i)];
      const status = li.querySelector(".status");
      status.textContent = "Sending…";
      try {
        await YUM.yt("comments", { method: "POST", params: { part: "snippet" }, body: { snippet: { parentId: thread.id, textOriginal: text } } });
        li.classList.add("sent"); status.textContent = "✓ Replied"; ok++;
      } catch (err) {
        li.classList.add("failed"); status.textContent = "✕ " + err.message; fail++;
        if (/quota/i.test(err.message)) { feedback("YouTube API quota exceeded. Stopped early.", "danger"); break; }
      }
      feedback(`Sent ${ok} / ${rows.length}` + (fail ? ` · ${fail} failed` : ""), fail ? "danger" : "success");
      await sleep(1500);
    }
    $("bkReplyBtn").disabled = false;
  });

  // Load the video list the first time the tool is opened while signed in.
  const maybeLoad = () => { if (location.hash === "#bulk" && YUM.me()) loadVideos(false); };
  document.addEventListener("yum:tool", maybeLoad);
  document.addEventListener("yum:signedin", maybeLoad);
})();
