# YoutubeUtilityManager

A set of YouTube tools that runs locally:

- **Downloader** (home page). Paste a link and download in full quality.
  - **Video:** Best / 8K / 4K / 2K (1440p) / 1080p / 720p / 480p / 360p…, depending on what the video offers
  - **Encoding:** original streams (lossless merge, fastest), H.264/AAC (plays everywhere), or compressed (H.264 CRF 28, smaller)
  - **Container:** MP4, MOV (QuickTime / Final Cut), MKV or WebM. MOV is a lossless copy up to 1080p; above 1080p YouTube only has VP9/AV1, which MOV can't hold, so the video is converted to H.264
  - **Audio only:** MP3 (with cover art), M4A/AAC, Opus, FLAC, WAV, or the original stream; 96–320 kbps
  - **Section / duration selection:** download just part of a video or track (start/end slider or typed times like `1:23`, with an in-page preview). Clips fetch only the HLS segments that cover the range, 8 at a time, then trim locally, so a 30 s clip from a 3 h livestream takes a few seconds. Audio cuts are exact. Video cuts snap to keyframes unless you tick "frame-accurate"
  - Live progress (speed and ETA), cancel, and files auto-deleted after 1 hour
- **Dashboard** (`/dashboard`, needs Google sign-in). Its tools:
  - **Mass Comment Reply:** scan a video's comments, filter by keyword, skip threads you already replied to, pick which ones to answer, and reply to all of them.
  - **Mass Description Editor:** pick videos from your uploads (search, select all, or paste links), then:
    - **replace** the whole description,
    - **find & replace** a string (leave the replacement empty to remove it), or
    - **add** text to the top or bottom.

    You see a before/after preview for every video before anything is saved. Titles, tags and categories are kept. You can download a JSON backup and revert with one click. YouTube's API quota allows about 200 updates a day.
  - **Metadata:** bulk-edit tags across your videos (search by title or tag, select all). **Add** tags, **remove** them, or **replace** them all, with a before/after preview, YouTube's 500-character tag limit checked, and backup and revert. Save tag lists you reuse (stored in your browser) and add a list in one click.
  - **Transfer & Duplicate:** connect more than one channel, then move videos between them. Each video is downloaded and re-uploaded with the same title, description, tags, category, visibility and thumbnail. **Transfer** deletes the original once the copy has finished processing; **Duplicate** keeps it. Limited to 3 videos a day (each upload costs 1,600 of YouTube's 10,000 daily API units). Views, likes, comments and the URL don't carry over, private videos can't be moved, and uploads from an API project that hasn't passed YouTube's audit stay private. Also links to Google's pages for deleting a channel or Gmail, which apps can't do.
  - **Bulk Actions:** browse and filter all your videos, then download them, edit their descriptions or tags, or reply to their comments in one go.

## Requirements

- Node.js 18+
- Python 3.10+, used only to install [yt-dlp](https://github.com/yt-dlp/yt-dlp) into a local `.venv`
- A JavaScript runtime for yt-dlp's YouTube challenge solver: **Node 20+** or [deno](https://deno.com). Without one, YouTube hides most HD/4K formats. The app picks one automatically, in this order:
  1. `JS_RUNTIME` from `.env`
  2. `./bin/deno`
  3. the Node running the server, if it's v20+
  4. the newest Node 20+ installed with nvm

You don't need to install ffmpeg. It comes with the npm dependencies (`ffmpeg-static`, `ffprobe-static`).

## Run

```bash
npm install            # also runs `npm run setup`: creates .venv with yt-dlp, links ffmpeg into ./bin
cp .env.example .env.local   # optional; only needed for the dashboard sign-in (.env also works)
npm start              # or: npm run dev (auto-restart)
```

YouTube changes often, and an outdated yt-dlp is the most common reason downloads break. To update it:

```bash
npm run setup -- --update
```

Open http://localhost:3000.

## Dashboard sign-in setup

1. In [Google Cloud Console](https://console.cloud.google.com/), enable **YouTube Data API v3**.
2. Go to **Credentials → Create credentials → OAuth client ID → Web application**.
3. Add `http://localhost:3000` to **Authorized JavaScript origins**.
4. Put the client ID in `.env.local` (or `.env`) as `GOOGLE_CLIENT_ID=...` and restart.

Sign-in uses Google Identity Services. The old `gapi.auth2` library was shut down by Google.

## API

| Method | Path | Description |
| --- | --- | --- |
| `POST` | `/api/info` | `{ url }` → title, thumbnail, duration, available qualities |
| `POST` | `/api/jobs` | `{ url, mode: "video", height, encoding, container }` or `{ url, mode: "audio", audioFormat, audioBitrate }`, plus optional `start` / `end` (seconds or `"mm:ss"`) and `preciseCut` → `{ id }` |
| `GET` | `/api/jobs/:id/events` | Server-sent events with progress |
| `GET` | `/api/jobs/:id/file` | Download the finished file |
| `DELETE` | `/api/jobs/:id` | Cancel a job |

The download engine in `lib/downloader.js` doesn't depend on any framework. `createJob(url, opts, { maxHeight })` accepts a server-side resolution cap, so a host app can set limits by plan (e.g. free users get 720p).

## Legal

Only download videos you own or have permission to use, and follow YouTube's Terms of Service.

## Host it for Influanto

Influanto's YouTube Downloader tool uses this server for the downloads (Influanto runs on Vercel, which can't run yt-dlp or ffmpeg). Influanto decides the quality cap (720p for free users, full quality for Pro) and starts each download through `POST /api/partner/jobs`. The browser then follows progress and downloads the file from this server directly, with a per-download access token.

1. Deploy this repo with the `Dockerfile` (Railway, Render or Fly). Give it a few GB of disk; files are deleted after an hour.
2. Set these environment variables on the host:
   - `PARTNER_KEY`: a long random secret (`openssl rand -hex 32`). With it set, nobody else can start downloads here.
   - `ALLOWED_ORIGINS`: `https://www.influanto.com,https://influanto.com`
   - `MAX_ACTIVE_JOBS` (optional, default 4)
3. In Influanto's Vercel settings, set `YT_DOWNLOADER_URL` to this server's URL and `YT_DOWNLOADER_KEY` to the same `PARTNER_KEY`.

If YouTube starts refusing downloads ("Sign in to confirm you're not a bot"), the host's IP is being blocked. Redeploying to update yt-dlp fixes most other failures.
