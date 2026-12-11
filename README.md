# Clips shelf (Workrooms plugin)

Every clip BraveBrand has made, in a folder per long video. Each clip carries its status (Draft, Scheduled,
Published), the platforms it went to (links to the live post) and when; each folder shows the long video, its
DM keyword (orange when live) and its clip counts. Install from GitHub in Workrooms (Settings → Plugins →
Manage plugins → Add) and open **Clips** in the sidebar.

- Each clip card: the frame with a play button (plays a small preview right there), then its tags in the Workshop
  board's style (status, IG / FB / YT linking to the live post), title, date.
- Filters: brand (All, BraveBrand, Paul Counsel), status, and a search over clip and video titles.
- Folders with clips still to go out come first, then by newest clip.
- **Move** on a clip files it in another folder or a new one (kept for every device; "Back to where it was
  filed automatically" undoes it). Nothing is changed in Social studio, YouTube, Instagram or Facebook.

## Where the clips come from

`content-workshop/tools/clips-feed.py` on Brave-HQ (read only, every 15 minutes):

- Folders: the content library's clip sets (one per long video; the hourly library sync matches published clips
  to their long video by what's said), plus named folders from `stations/5-clips/folders.json`.
- Clips: the published clips in those sets, merged with Social studio video posts (drafts, scheduled, published).
  The Instagram, Facebook and YouTube copies of one video are one clip.
- A Social studio post not yet in the library is filed by "(KEYWORD)" in its title, then by a folders.json rule,
  else under "No long video yet".
- A small preview (360 px, under 15 MB) of every clip is made once and kept on media.bravebrand.com; the plugin
  loads it through the host (`requestBytes`, network origin media.bravebrand.com) because Workrooms only plays
  video from local blob addresses.
- Thumbnails that would expire (Instagram, Facebook) are copied once to media.bravebrand.com.

The feed lands in the Canvas of the "Clips shelf data" channel (3461aafc…). This plugin copies it there itself when
it runs on Brave-HQ (its one host command reads the feed file; on any other machine the file isn't there and the
plugin only reads). Hand moves live in the Canvas of "Clips shelf folders" (16081542…): `moves` and `folders`,
newest change wins.

## Tests

`node --test tests/*.mjs`
