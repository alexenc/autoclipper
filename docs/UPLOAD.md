# Uploading clips to YouTube Shorts and TikTok

Clipper uploads **approved, up-to-date** clips from the review UI (**⇪ Upload to Shorts / TikTok…** under the clip
controls). Every upload is one click plus a confirmation, nothing is posted automatically, and every attempt is
logged in `work/<video_id>/publish_log.jsonl`.

Each platform needs a free developer app that you create once. Its keys go in `.env`, and the sign-in tokens for
your test accounts are saved in `.secrets/` (git-ignored). You always sign in on the platform's own page in your
browser, so Clipper never sees your password.

> Until Google or TikTok audits your app, every upload is **private** (YouTube "private", TikTok "only me").
> That is fine for test accounts. Make a video public later from the platform's app or studio.

## YouTube Shorts

1. Go to <https://console.cloud.google.com/> and create a project (for example "clipper").
2. **APIs & Services → Library**: enable **YouTube Data API v3**.
3. **APIs & Services → OAuth consent screen**:
   - User type **External**, publishing status **Testing**.
   - Add the scopes `.../auth/youtube.upload` and `.../auth/youtube.readonly`.
   - Under **Test users**, add the Google account that owns your test channel.
4. **APIs & Services → Credentials → Create credentials → OAuth client ID**, application type **Desktop app**.
   Loopback redirects (`http://127.0.0.1:<port>`) are allowed automatically, so you don't need to enter a redirect URI.
5. Put the client ID and secret in `.env`:
   ```
   YOUTUBE_CLIENT_ID=....apps.googleusercontent.com
   YOUTUBE_CLIENT_SECRET=...
   ```
6. Restart the review server. Then open the upload dialog, click **Connect YouTube Shorts** and sign in with the
   test account. The dialog shows "Connected as <channel>".

**Limits:**
- The default quota is 10,000 units/day, and one upload costs about 1,600, so roughly **6 uploads a day**.
- A vertical clip under 3 minutes is listed as a Short. Clipper also adds `#Shorts` to the description.
- With the consent screen in Testing, the refresh token expires after 7 days, so you reconnect once a week.

## TikTok

1. Go to <https://developers.tiktok.com/> → **Manage apps → Connect an app**, platform **Desktop**.
2. Add the products **Login Kit** and **Content Posting API** (turn on **Direct Post** in the Content Posting API settings).
3. Scopes: `user.info.basic`, `video.upload`, `video.publish`.
4. Login Kit → **Redirect URI**: `http://localhost:*/callback/` (wildcard port).
5. **Sandbox** (top of the app page): create a sandbox and add your TikTok test account as a **target user**.
   Unaudited apps can only post for those accounts.
6. Put the sandbox's client key and secret in `.env`:
   ```
   TIKTOK_CLIENT_KEY=...
   TIKTOK_CLIENT_SECRET=...
   TIKTOK_POST_MODE=direct    # or "inbox": sends a draft you finish in the TikTok app
   ```
7. Restart the review server, click **Connect TikTok** and sign in with the test account.

**Limits:**
- Unaudited apps can only post with privacy **only me** (`SELF_ONLY`), and TikTok may require the test account
  to be set to private. The dialog lists the privacy levels TikTok currently allows for the account.
- There is a cap of about 6 API requests per minute per account. Upload one clip at a time.

## Command line

```
npm run clipper -- auth status
npm run clipper -- auth connect youtube
npm run clipper -- auth connect tiktok
npm run clipper -- auth disconnect tiktok
```

## What gets sent

- **YouTube:**
  - Title: the dialog's title (max 100 chars).
  - Description, plus `#Shorts`.
  - Tags: the hashtags you enter.
  - Category: "People & Blogs".
  - Not made for kids.
  - The privacy you pick.
- **TikTok:** the title plus the hashtags as the caption, and the privacy you pick. Comments, duets and stitches stay on.
- The file uploaded is the rendered clip in `work/<video_id>/clips/<clip>.mp4`, the same file as the export.
