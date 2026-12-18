# Relist Button for Vinted

[![Chrome Web Store](https://img.shields.io/chrome-web-store/v/pjppppcemelnhkfaanjaiiocalomcnde?label=Chrome%20Web%20Store&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/relist-button-for-vinted/pjppppcemelnhkfaanjaiiocalomcnde) [![Firefox Add-ons](https://img.shields.io/amo/v/relist-button-for-vinted?label=Firefox%20Add-ons&logo=firefoxbrowser&logoColor=white)](https://addons.mozilla.org/addon/relist-button-for-vinted/)

A browser extension for **Chrome** and **Firefox** that relists your own Vinted items in one click. It creates a new listing with the same photos and details, then deletes, hides or keeps the original: your choice.

It works on all Vinted country sites. The interface is in English, German, French, Italian and Dutch, and follows the language you use on Vinted.

_Unofficial: not affiliated with or endorsed by Vinted._

![The relist dialog](store/screenshots/en-1.png)
![Relist buttons on your profile](store/screenshots/en-2.png)

## Where the button appears

- **On your own item page:** a **Relist** button in Vinted's own row of buttons, right below the edit button. Sold and reserved items are refused when you open it.
- **On your profile** (the grid of all your items): a **Relist** button under every item that can be relisted, below Vinted's bump button. Sold, reserved and draft items get none.

The buttons copy the look of the Vinted buttons next to them (font, colour, size, corners), so they fit in rather than stand out. Nothing floats over the page, and the edit form gets no button at all.

## What it copies

The extension copies:

- the photos, in their original order
- the title, description and price (you can change the price in the dialog)
- the category, brand, size, condition and other attributes
- the colours, package size, ISBN/IMEI, measurements, manufacturer info and product model

The new listing does **not** inherit the original's favourites, views, messages, offers or bumps. That's how relisting works on Vinted.

## Use

1. Click **Relist** on your item page, or under an item on your profile.
2. Check the price and choose what happens to the original: **delete** (default), **hide** or **keep**. The choice is remembered.
3. Click **Relist now**. The extension copies the photos, creates the new listing, then handles the original.
   - From an item page, it then opens the new listing.
   - From your profile, you stay where you are, scroll position included. The card shows **✓ Relisted**, and a deleted or hidden original fades out. The new listing appears in the grid the next time you load the page.

The new listing is always created **first**. The original is only deleted or hidden once the new one exists.

- **Something fails before the new listing exists:** the original is untouched, the dialog shows Vinted's error message, and you can try again.
- **Vinted gives no clear answer** (timeout, gateway error): the extension looks in your newest items for a listing carrying the photos it just uploaded, three times over about 15 seconds.
  - If the listing is there, the relist simply carries on.
  - If it isn't, the dialog says the outcome is unclear, and **Try again** first looks once more before it creates anything.
- **Deleting or hiding the original fails:** you get a warning, a link to the new listing, and a button that retries only that step.
- **You open the dialog on an item you relisted in the last 30 days:** it says so, because relisting it again makes another copy.

## Account safety

Vinted publishes no limits for this. Its terms (section 6) don't allow external software tools on the platform unless Vinted has approved them, and a relist button is such a tool. **No extension can make this risk-free.** What this one does to stay close to normal manual use:

- **Nothing runs on its own.** Every relist starts with your click, one item at a time. There are no background jobs, no scheduling and no bulk mode.
- **Same requests as the site.** It runs inside the Vinted page and makes the same calls as Vinted's own upload form, with your normal login, browser and headers. It doesn't fake anything.
- **Paced writes.** Photo uploads, the new listing and the deletion are spaced about 0.6 s apart instead of fired back to back.
- **A one-minute break between relists.** The button counts down until the next relist can start. A relist that is still running counts too, so a second tab can't start one at the same time.
- **Backs off when Vinted pushes back.** On HTTP 429 ("too many requests") it stops at once and makes no further requests. Relisting then pauses for 10 minutes, or longer if Vinted asks. The pause applies in every tab, and also to retrying the deletion of the original.
- **Never touches bot checks.** If Vinted's bot protection asks for a check, the extension stops and asks you to reload the page and complete it yourself. It never tries to solve or get around the check.
- **Few requests.**
  - On item pages, nothing is requested until you open the dialog.
  - On your profile, one request per 96 items finds out which ones can be relisted.
  - Other people's pages cause no requests at all.
- **Warns on busy days.** After 10 relists within 24 hours, the dialog shows a warning. Mass relisting is exactly the pattern Vinted watches for.

Practical advice: relist a few items now and then, not your whole wardrobe at once. Don't relist the same item every day. Vinted's paid bump is the approved way to push an item.

These limits are cautious guesses, not numbers from Vinted. They lower the chance of being flagged but can't rule it out.

## Install

### From the stores

- **Chrome:** [Relist Button for Vinted in the Chrome Web Store](https://chromewebstore.google.com/detail/relist-button-for-vinted/pjppppcemelnhkfaanjaiiocalomcnde)
- **Firefox** (desktop): [Relist Button for Vinted on Firefox Add-ons](https://addons.mozilla.org/addon/relist-button-for-vinted/)

### Chrome (and Edge, Brave, Opera, …) from this folder

1. Run `npm install && npm run build`, or use this folder directly.
2. Open `chrome://extensions` and turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose `dist/chrome` (or this folder).

### Firefox (140 or newer) from this folder

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and choose `manifest.json` in `dist/firefox` (or in this folder).

Firefox removes temporary add-ons when it restarts. For a permanent private install:

1. Sign the add-on as unlisted, using a free addons.mozilla.org account: `npx web-ext sign --channel=unlisted --source-dir dist/firefox --api-key=… --api-secret=…`
2. Install the `.xpi` file that command produces.

## How it works

The extension is one content script (`src/relist.js`). It runs inside the Vinted page and uses the same internal API calls as Vinted's own web app:

| Step | Request |
| --- | --- |
| Load the item as the edit form sees it | `GET /api/v2/item_upload/items/:id` |
| Upload each photo (re-encoded like Vinted's uploader: max 1600 px, JPEG 95 %) | `POST /api/v2/photos` |
| Create the new listing | `POST /api/v2/item_upload/items` |
| Delete or hide the original | `POST /api/v2/items/:id/delete` or `PUT /api/v2/items/:id/is_hidden` |
| Find which items can be relisted (not sold or reserved), on your profile and when the dialog opens on an item page | `GET /api/v2/wardrobe/:user/items` |

Ownership is read from the page. On your own items Vinted shows edit, delete and bump buttons, and on your profile it shows a bump button on every card.

Photos are re-encoded the way Vinted's own uploader does it. Some browsers fake canvas output to resist fingerprinting: LibreWolf, Mullvad Browser, Tor Browser, and Firefox with `privacy.resistFingerprinting`. In those browsers the original photo files are uploaded unchanged instead.

**Privacy:** nothing is sent anywhere except to Vinted itself. The extension has no background script, no special browser permissions, no analytics and no remote code. Details: [PRIVACY.md](PRIVACY.md).

## Caveats

- This is unofficial. It relies on Vinted's internal web API, which can change without notice. If it does, relisting fails with an error, and the original is never deleted before the new listing exists.
- Untested on Firefox for Android.

## Troubleshooting

You can see exactly what would be sent for an item without changing anything. Open the browser console on a Vinted page and run:

```js
await __vintedRelist.preview('1234567890') // your item id from the URL
```

`__vintedRelist.pacing()` shows how many relists were counted in the last 24 hours and how long the current break lasts.

## Development

```bash
npm install
```

Run the Chromium end-to-end tests against a mocked Vinted:

```bash
npm test
```

Run the main flow in headless Firefox (needs Firefox installed):

```bash
npm run test:firefox
```

Run the Chromium tests against the built Chrome package:

```bash
npm run test:package
```

Build, then run Mozilla's add-on linter on the Firefox package:

```bash
npm run lint
```

Build the store packages in `dist/` (Chrome and Firefox):

```bash
npm run build
```

Render the PNG icons from `icons/*.svg`:

```bash
npm run icons
```

Render the store screenshots and promo tiles (demo pages, no real data):

```bash
npm run store-assets
```

The tests load the real extension and answer every Vinted request with the mock in `test/mock-vinted.mjs`. The mock's response shapes were taken from vinted.de. Nothing touches the real site.

Test the store publishing scripts against a mock of both store APIs:

```bash
npm run test:publish
```

Releasing: the first release by hand, [RELEASE.md](RELEASE.md); every update after that from a version tag, [store/AUTOMATED-RELEASES.md](store/AUTOMATED-RELEASES.md). Changes per version: [CHANGELOG.md](CHANGELOG.md). Store texts: [store/LISTING.md](store/LISTING.md).

## License

MIT, see [LICENSE](LICENSE).
