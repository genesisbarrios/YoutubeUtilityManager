// Metadata tool: bulk-edit video tags, with saved tag lists. Depends on window.YUM from dashboard.js.

const MAX_TAG_CHARS = 500; // YouTube's limit for all tags on a video

/** "a, b ,, c" → ["a","b","c"], trimmed, de-duplicated (case-insensitive, first spelling wins). */
function parseTags(text) {
  const seen = new Set(), out = [];
  for (const raw of String(text || "").split(/[,\n]/)) {
    const t = raw.trim().replace(/^#/, "").replace(/\s+/g, " ");
    const k = t.toLowerCase();
    if (t && !seen.has(k)) { seen.add(k); out.push(t); }
  }
  return out;
}

/** Characters YouTube counts: each tag, +2 quotes for tags with spaces, plus the commas between them. */
function tagChars(tags) {
  if (!tags.length) return 0;
  return tags.reduce((n, t) => n + t.length + (t.includes(" ") ? 2 : 0), 0) + tags.length - 1;
}

// Pure: the new tag list for one video.
// edit = { mode: "add" | "remove" | "replace", tags: string[] }
// Returns { next, changed, added, removed, error, note }
function transformTags(current, edit) {
  current = current || [];
  const lower = (a) => new Set(a.map((t) => t.toLowerCase()));
  let next;
  if (edit.mode === "add") {
    const have = lower(current);
    next = [...current, ...edit.tags.filter((t) => !have.has(t.toLowerCase()))];
  } else if (edit.mode === "remove") {
    const drop = lower(edit.tags);
    next = current.filter((t) => !drop.has(t.toLowerCase()));
  } else {
    next = [...edit.tags];
  }
  const before = lower(current), after = lower(next);
  const added = next.filter((t) => !before.has(t.toLowerCase()));
  const removed = current.filter((t) => !after.has(t.toLowerCase()));
  const changed = added.length > 0 || removed.length > 0 || next.join("\u0000") !== current.join("\u0000");
  let error = null, note = "";
  if (!changed) note = edit.mode === "add" ? "Already has these tags" : edit.mode === "remove" ? "Has none of these tags" : "Same tags";
  else if (next.some((t) => /[<>]/.test(t))) error = "YouTube doesn't allow < or > in tags";
  else if (tagChars(next) > MAX_TAG_CHARS) error = `Over YouTube's ${MAX_TAG_CHARS}-character tag limit (${tagChars(next)})`;
  return { next, changed, added, removed, error, note };
}

if (typeof module !== "undefined") module.exports = { parseTags, tagChars, transformTags };

if (typeof document !== "undefined") (function () {
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const LISTS_KEY = "yum_tag_lists";
  const videos = new Map(); // id -> { id, title, tags, thumb, published, privacy }
  const order = [];
  const selected = new Set();
  let loadedFor = null, loading = false, loadPromise = null, mode = "add", plan = [], backup = new Map();

  // ---------- Load videos ----------
  function loadVideos(force) {
    if (loading) return loadPromise;
    loadPromise = loadVideosNow(force);
    return loadPromise;
  }

  async function loadVideosNow(force) {
    const me = YUM.me();
    if (!me || loading || (!force && loadedFor === me.id)) return;
    if (!me.uploads) { $("tgCount").textContent = "No uploads playlist found for this channel."; return; }
    loading = true;
    videos.clear(); order.length = 0; selected.clear();
    $("tgCount").textContent = "Loading your videos…";
    $("tgList").innerHTML = "";
    try {
      let pageToken;
      do {
        const params = { part: "contentDetails", playlistId: me.uploads, maxResults: "50" };
        if (pageToken) params.pageToken = pageToken;
        const page = await YUM.yt("playlistItems", { params });
        await fetchVideoDetails((page.items || []).map((i) => i.contentDetails.videoId));
        $("tgCount").textContent = `Loading your videos… ${order.length}`;
        pageToken = page.nextPageToken;
      } while (pageToken);
      loadedFor = me.id;
    } catch (err) {
      $("tgCount").textContent = "Couldn't load videos: " + err.message;
    } finally {
      loading = false;
      renderVideos();
    }
  }

  async function fetchVideoDetails(ids, { raw = false } = {}) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const data = await YUM.yt("videos", { params: { part: "snippet,status", id: ids.slice(i, i + 50).join(","), maxResults: "50" } });
      for (const v of data.items || []) {
        out.push(v);
        if (raw) continue;
        if (!videos.has(v.id)) order.push(v.id);
        videos.set(v.id, {
          id: v.id,
          title: v.snippet.title,
          tags: v.snippet.tags || [],
          thumb: (v.snippet.thumbnails.medium || v.snippet.thumbnails.default || {}).url,
          published: v.snippet.publishedAt,
          privacy: v.status && v.status.privacyStatus,
        });
      }
    }
    return out;
  }

  function renderVideos() {
    const q = $("tgSearch").value.trim().toLowerCase();
    const list = $("tgList");
    list.innerHTML = "";
    const visible = order.filter((id) => {
      const v = videos.get(id);
      return !q || v.title.toLowerCase().includes(q) || v.tags.some((t) => t.toLowerCase().includes(q));
    });
    for (const id of visible) {
      const v = videos.get(id);
      const li = document.createElement("li");
      li.dataset.id = id;
      li.innerHTML = '<input type="checkbox"><img alt="" loading="lazy"><div><strong></strong><small></small><small class="tags"></small></div>';
      li.querySelector("input").checked = selected.has(id);
      li.querySelector("img").src = v.thumb || "";
      li.querySelector("strong").textContent = v.title;
      li.querySelector("small").textContent = [new Date(v.published).toLocaleDateString(), v.privacy !== "public" ? v.privacy : "", `${v.tags.length} tag${v.tags.length === 1 ? "" : "s"}`].filter(Boolean).join(" · ");
      li.querySelector(".tags").textContent = v.tags.length ? v.tags.join(", ") : "No tags";
      list.appendChild(li);
    }
    if (!visible.length && !loading) list.innerHTML = '<li class="empty">' + (order.length ? "No videos match that filter." : "No videos found.") + "</li>";
    $("tgSelectAll").checked = visible.length > 0 && visible.every((id) => selected.has(id));
    $("tgSelectAll").dataset.visible = JSON.stringify(visible);
    $("tgCount").textContent = `${selected.size} selected · ${visible.length}${q ? " matching" : ""} of ${order.length} videos`;
  }

  $("tgList").addEventListener("click", (e) => {
    const li = e.target.closest("li[data-id]");
    if (!li) return;
    const cb = li.querySelector("input");
    if (e.target !== cb) cb.checked = !cb.checked;
    cb.checked ? selected.add(li.dataset.id) : selected.delete(li.dataset.id);
    renderVideos();
  });
  $("tgSelectAll").addEventListener("change", (e) => {
    JSON.parse(e.target.dataset.visible || "[]").forEach((id) => (e.target.checked ? selected.add(id) : selected.delete(id)));
    renderVideos();
  });
  $("tgSearch").addEventListener("input", renderVideos);
  $("tgReload").addEventListener("click", () => loadVideos(true));

  // ---------- Edit mode + tag input ----------
  const LABELS = { add: "Tags to add", remove: "Tags to remove", replace: "New tags (replace everything)" };
  $("tgModes").addEventListener("click", (e) => {
    const t = e.target.closest(".tab");
    if (!t) return;
    mode = t.dataset.mode;
    document.querySelectorAll("#tgModes .tab").forEach((x) => x.classList.toggle("active", x === t));
    $("tgInputLabel").textContent = LABELS[mode];
    $("tgReview").hidden = true;
    renderInput();
  });

  function renderInput() {
    const tags = parseTags($("tgInput").value);
    const chips = $("tgChips");
    chips.innerHTML = "";
    for (const t of tags) {
      const s = document.createElement("span");
      s.className = "tag-chip " + (mode === "remove" ? "remove" : "add");
      s.textContent = t;
      chips.appendChild(s);
    }
    const n = tagChars(tags);
    $("tgInputCount").textContent = tags.length ? `${tags.length} tag${tags.length === 1 ? "" : "s"} · ${n} / ${MAX_TAG_CHARS} characters` : "";
    $("tgInputCount").classList.toggle("over", n > MAX_TAG_CHARS);
  }
  $("tgInput").addEventListener("input", () => { renderInput(); $("tgReview").hidden = true; });

  // ---------- Saved tag lists (this browser) ----------
  function readLists() {
    try { const v = JSON.parse(localStorage.getItem(LISTS_KEY) || "[]"); return Array.isArray(v) ? v : []; } catch { return []; }
  }
  function writeLists(lists) {
    try { localStorage.setItem(LISTS_KEY, JSON.stringify(lists)); return true; } catch { alert("Couldn't save lists in this browser."); return false; }
  }
  function renderLists(selectName) {
    const sel = $("tgListSelect");
    const lists = readLists().sort((a, b) => a.name.localeCompare(b.name));
    sel.innerHTML = '<option value="">' + (lists.length ? "Choose a saved list…" : "No saved lists yet") + "</option>";
    for (const l of lists) {
      const o = document.createElement("option");
      o.value = l.name;
      o.textContent = `${l.name} (${l.tags.length})`;
      sel.appendChild(o);
    }
    if (selectName) sel.value = selectName;
  }
  $("tgListSave").addEventListener("click", () => {
    const name = $("tgListName").value.trim() || $("tgListSelect").value;
    const tags = parseTags($("tgInput").value);
    if (!name) return alert("Give the list a name.");
    if (!tags.length) return alert("Type some tags first.");
    const lists = readLists();
    const i = lists.findIndex((l) => l.name.toLowerCase() === name.toLowerCase());
    if (i >= 0 && !confirm(`Update the saved list "${lists[i].name}"?`)) return;
    if (i >= 0) lists[i] = { name: lists[i].name, tags }; else lists.push({ name, tags });
    if (writeLists(lists)) { $("tgListName").value = ""; renderLists(i >= 0 ? lists[i].name : name); }
  });
  $("tgListUse").addEventListener("click", () => {
    const l = readLists().find((x) => x.name === $("tgListSelect").value);
    if (!l) return alert("Choose a saved list.");
    $("tgInput").value = parseTags([$("tgInput").value, l.tags.join(", ")].join(",")).join(", ");
    renderInput();
    $("tgReview").hidden = true;
  });
  $("tgListDelete").addEventListener("click", () => {
    const name = $("tgListSelect").value;
    if (!name || !confirm(`Delete the saved list "${name}"?`)) return;
    writeLists(readLists().filter((l) => l.name !== name));
    renderLists();
  });
  renderLists();

  // ---------- Preview ----------
  const chip = (t, cls) => { const s = document.createElement("span"); s.className = "tag-chip" + (cls ? " " + cls : ""); s.textContent = t; return s; };

  $("tgPreviewBtn").addEventListener("click", () => {
    const tags = parseTags($("tgInput").value);
    if (!selected.size) return alert("Select at least one video.");
    if (mode !== "replace" && !tags.length) return alert(mode === "add" ? "Enter the tags to add." : "Enter the tags to remove.");
    if (mode === "replace" && !tags.length && !confirm("No tags entered. Remove all tags from the selected videos?")) return;
    const edit = { mode, tags };
    plan = [...selected].filter((id) => videos.has(id)).map((id) => ({ id, ...transformTags(videos.get(id).tags, edit) }));
    renderPlan();
  });

  function renderPlan() {
    const list = $("tgPreviewList");
    list.innerHTML = "";
    const changes = plan.filter((p) => p.changed && !p.error);
    const skipped = plan.filter((p) => !p.changed);
    const errors = plan.filter((p) => p.error);
    for (const p of plan) {
      const v = videos.get(p.id);
      const li = document.createElement("li");
      li.dataset.id = p.id;
      const badge = p.error ? ["err", p.error]
        : !p.changed ? ["", p.note || "No change"]
        : ["change", [p.added.length && `+${p.added.length}`, p.removed.length && `−${p.removed.length}`].filter(Boolean).join(" ") || "Reordered"];
      li.innerHTML = '<details><summary><strong></strong><span class="badge"></span></summary><div class="tag-diff"><small>Before</small><div class="tag-chips before"></div><small>After</small><div class="tag-chips after"></div></div></details>';
      li.querySelector("strong").textContent = v.title;
      const b = li.querySelector(".badge");
      b.className = "badge " + badge[0];
      b.textContent = badge[1];
      const removed = new Set(p.removed.map((t) => t.toLowerCase())), added = new Set(p.added.map((t) => t.toLowerCase()));
      const before = li.querySelector(".before"), after = li.querySelector(".after");
      v.tags.forEach((t) => before.appendChild(chip(t, removed.has(t.toLowerCase()) ? "remove" : "")));
      p.next.forEach((t) => after.appendChild(chip(t, added.has(t.toLowerCase()) ? "add" : "")));
      if (!v.tags.length) before.textContent = "(no tags)";
      if (!p.next.length) after.textContent = "(no tags)";
      list.appendChild(li);
    }
    const parts = [`${changes.length} video${changes.length === 1 ? "" : "s"} will be updated`];
    if (skipped.length) parts.push(`${skipped.length} unchanged`);
    if (errors.length) parts.push(`${errors.length} can't be updated`);
    $("tgSummary").textContent = parts.join(" · ") + ". Click a video to compare its tags.";
    $("tgSummary").className = "alert " + (errors.length ? "danger" : "");
    $("tgApplyBtn").textContent = `Update ${changes.length} video${changes.length === 1 ? "" : "s"}`;
    $("tgApplyBtn").disabled = !changes.length;
    $("tgRevertBtn").hidden = true;
    $("tgReview").hidden = false;
    $("tgReview").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function setRowStatus(id, kind, text) {
    const b = document.querySelector(`#tgPreviewList li[data-id="${id}"] .badge`);
    if (b) { b.className = "badge " + kind; b.textContent = text; }
  }

  // videos.update replaces the whole snippet: send title/description/category back unchanged.
  function snippetFor(fresh, tags) {
    const s = fresh.snippet;
    const out = { title: s.title, categoryId: s.categoryId, description: s.description || "", tags };
    if (s.defaultLanguage) out.defaultLanguage = s.defaultLanguage;
    if (s.defaultAudioLanguage) out.defaultAudioLanguage = s.defaultAudioLanguage;
    return out;
  }

  // ---------- Apply ----------
  $("tgApplyBtn").addEventListener("click", async () => {
    const edit = { mode, tags: parseTags($("tgInput").value) };
    const todo = plan.filter((p) => p.changed && !p.error);
    if (!todo.length) return;
    if (!confirm(`Update the tags on ${todo.length} video(s)? You can revert afterwards from this page.`)) return;
    $("tgApplyBtn").disabled = true;
    $("tgPreviewBtn").disabled = true;
    backup = new Map();
    let ok = 0, fail = 0;
    try {
      // re-read the latest snippets so changes made elsewhere since loading aren't overwritten
      const fresh = new Map((await fetchVideoDetails(todo.map((p) => p.id), { raw: true })).map((v) => [v.id, v]));
      for (const p of todo) {
        const f = fresh.get(p.id);
        if (!f) { setRowStatus(p.id, "err", "Video not found"); fail++; continue; }
        const original = f.snippet.tags || [];
        const r = transformTags(original, edit);
        if (r.error) { setRowStatus(p.id, "err", r.error); fail++; continue; }
        if (!r.changed) { setRowStatus(p.id, "", "Already up to date"); continue; }
        setRowStatus(p.id, "change", "Updating…");
        try {
          await YUM.yt("videos", { method: "PUT", params: { part: "snippet" }, body: { id: p.id, snippet: snippetFor(f, r.next) } });
          backup.set(p.id, { title: f.snippet.title, tags: original });
          const v = videos.get(p.id);
          if (v) v.tags = r.next;
          setRowStatus(p.id, "ok", "✓ Updated");
          ok++;
        } catch (err) {
          setRowStatus(p.id, "err", err.message);
          fail++;
          if (/quota/i.test(err.message)) { $("tgSummary").textContent = "YouTube API quota exceeded. Stopped early."; break; }
        }
        $("tgSummary").textContent = `Updated ${ok} of ${todo.length}` + (fail ? ` · ${fail} failed` : "");
        await sleep(400);
      }
    } catch (err) {
      $("tgSummary").textContent = err.message;
    }
    $("tgSummary").className = "alert " + (fail ? "danger" : "success");
    $("tgRevertBtn").hidden = backup.size === 0;
    $("tgPreviewBtn").disabled = false;
    renderVideos();
  });

  // ---------- Backup & revert ----------
  $("tgBackupBtn").addEventListener("click", () => {
    const rows = backup.size ? [...backup].map(([id, b]) => ({ id, ...b }))
      : plan.map((p) => ({ id: p.id, title: videos.get(p.id).title, tags: videos.get(p.id).tags }));
    const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), videos: rows }, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `tags-backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  $("tgRevertBtn").addEventListener("click", async () => {
    if (!backup.size || !confirm(`Restore the previous tags on ${backup.size} video(s)?`)) return;
    $("tgRevertBtn").disabled = true;
    let ok = 0, fail = 0;
    const fresh = new Map((await fetchVideoDetails([...backup.keys()], { raw: true })).map((v) => [v.id, v]));
    for (const [id, b] of backup) {
      const f = fresh.get(id);
      if (!f) { fail++; continue; }
      try {
        await YUM.yt("videos", { method: "PUT", params: { part: "snippet" }, body: { id, snippet: snippetFor(f, b.tags) } });
        const v = videos.get(id);
        if (v) v.tags = b.tags;
        setRowStatus(id, "", "↺ Reverted");
        ok++;
      } catch (err) { setRowStatus(id, "err", "Revert failed: " + err.message); fail++; }
      await sleep(400);
    }
    $("tgSummary").textContent = `Reverted ${ok} video(s)` + (fail ? ` · ${fail} failed` : "");
    $("tgSummary").className = "alert " + (fail ? "danger" : "success");
    if (!fail) { backup.clear(); $("tgRevertBtn").hidden = true; }
    $("tgRevertBtn").disabled = false;
    renderVideos();
  });

  // Open with these videos selected (used by Bulk Actions → Edit tags)
  YUM.editTags = async (ids) => {
    location.hash = "#metadata";
    await loadVideos(false);
    await fetchVideoDetails(ids.filter((id) => !videos.has(id)));
    selected.clear();
    ids.forEach((id) => videos.has(id) && selected.add(id));
    $("tgSearch").value = "";
    renderVideos();
  };

  const maybeLoad = () => { if (location.hash === "#metadata" && YUM.me()) loadVideos(false); };
  document.addEventListener("yum:tool", maybeLoad);
  document.addEventListener("yum:signedin", maybeLoad);
})();
