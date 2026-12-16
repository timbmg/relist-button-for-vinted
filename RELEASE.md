# Releasing to the Chrome Web Store and Firefox Add-ons

Everything that can be prepared in this folder is prepared. What's left needs your accounts, your decisions and a public web page. This guide lists those steps in order, with copy-paste answers for the store forms.

This is for the first release. Updates after that go out from a version tag: see [store/AUTOMATED-RELEASES.md](store/AUTOMATED-RELEASES.md).

## 0. Decide first

These are judgement calls, not technicalities. Read them before you spend money on a developer account.

1. **Vinted's terms.** Section 6 of Vinted's terms (checked on vinted.de, December 2026) says users must not use external software tools such as bots, scrapers or crawlers on the platform unless Vinted has approved or allowed it, and it names promoting items as one example. The same section also forbids reverse engineering. A relist button is such a tool. Publishing it means:
   - Your users take an account risk. The listing says so plainly, in every language (`store/LISTING.md`); keep that.
   - Vinted can ask Google and Mozilla to take the listing down, or complain about the use of its name. Web searches in December 2026 showed several Vinted relist extensions in the Chrome Web Store, for example "Relister for Vinted". That shows it's possible, not that it's safe.
   - You publish under your own name or company (see step 2). Talk to a lawyer if that worries you; this guide is not legal advice.
2. **The name and look.** "Relist Button for Vinted" names Vinted only to say what it works with. The icon and screenshots use no Vinted logo or Vinted page design: the screenshots show neutral demo pages. Keep it that way. Using Vinted's logo, or a name that starts with "Vinted", reads as official. Chrome's policy forbids that: "Don't pretend to be someone else".
3. **Test once for real.** All tests run against a mock of Vinted's API. Before publishing, relist one of your own items with the extension, from the item page and from your profile.
4. **Public pages.** Both stores want a support or home page. Chrome also needs a public URL for the privacy policy. The simplest route is a public GitHub repository with `README.md` and `PRIVACY.md`. First fill in the contact line at the bottom of `PRIVACY.md`.
5. **License.** If you publish the source (needed for the GitHub route, and AMO asks for a license), pick one, for example MIT, and add a `LICENSE` file.

## 1. Build and check

```bash
npm install
```

```bash
npm test && npm run test:firefox && npm run test:package && npm run lint
```

```bash
npm run icons && npm run store-assets
```

That gives you:

| File | Use |
| --- | --- |
| `dist/relist-button-for-vinted-<version>-chrome.zip` | Upload to the Chrome Web Store (and Edge Add-ons) |
| `dist/relist-button-for-vinted-<version>-firefox.zip` | Upload to addons.mozilla.org |
| `icons/icon-128.png` | Chrome store icon (96 px artwork with 16 px padding, as Chrome asks) |
| `store/screenshots/<lang>-1…4.png` | Screenshots, 1280×800, per language |
| `store/promo-small.png` | Chrome small promo tile, 440×280 |
| `store/promo-marquee.png` | Chrome marquee tile, 1400×560 (optional) |
| `store/LISTING.md` | Summary and description in en/de/fr/it/nl |

## 2. Chrome Web Store

For a field-by-field copy-paste sheet with this repository's URLs filled in, see `store/CHROME-FORM.md`.

1. **Register** at the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole). Registration has a one-time fee; it has long been US$5, and the dashboard shows the current amount. The account email can't be changed later. 2-step verification on the Google account is required to publish.
2. **Trader or non-trader.** The EU Digital Services Act makes every Chrome Web Store developer declare this. If you declare yourself a trader, your legal name, address and phone number are shown publicly on the listing. Google quotes the EU definition: a trader acts for purposes relating to their trade, business, craft or profession. A free hobby extension with no ads, no paid features and no link to your work fits the non-trader wording. Google won't decide it for you ("Trader classification is a legal question"), and you can change the declaration later. As a non-trader, EU users are told that consumer protection law doesn't apply to contracts with you. See [Google's trader FAQ](https://developer.chrome.com/docs/webstore/program-policies/trader-verification-faq).
3. **New item**: upload the Chrome zip.
4. **Store listing** tab:
   - Description: the English text from `store/LISTING.md`; then add the other languages.
   - Category: Lifestyle → Shopping. Language: English.
   - Icon: `icons/icon-128.png`. Screenshots: `store/screenshots/en-1…4.png`, plus each language's own set in its localized listing. Small promo tile: `store/promo-small.png`. Marquee (optional): `store/promo-marquee.png`.
   - Homepage / support URL: your public page from step 0.
5. **Privacy** tab: copy the answers from the next section.
6. **Distribution**: Public (or Unlisted to test first with a link). Regions: all, or the countries Vinted operates in.
7. **Submit for review.** Review usually takes days. Expect longer, and possibly questions, the first time.

### Chrome privacy tab answers

**Single purpose**
> Adds a "Relist" button to the user's own items on Vinted. When clicked, it creates a new listing with the same photos and details, then deletes, hides or keeps the original, as the user chooses.

**Host permission justification** (the content script's `matches`: Vinted's 28 country domains)
> The extension's only code is a content script that must run on Vinted's websites. It shows the Relist button on the user's own items and calls Vinted's web API with the user's existing session to create the new listing. It runs on all Vinted country domains (vinted.de, vinted.fr, vinted.co.uk, …) so it works wherever the user sells, and on no other site. It requests no other permissions.

**Remote code**: No, I am not using remote code.

**Data usage**: tick **Website content**. The extension reads the user's own listing (text, photos, price) and sends it back to Vinted to create the new listing. Leave the other categories unticked:
- It doesn't read or store names, addresses, emails or passwords. Vinted's session cookie is sent by the browser, not read by the extension.
- It does use the numeric Vinted account ID, from the profile URL or Vinted's API, but only to ask Vinted for your own item list. If you'd rather over-declare, also tick "Personally identifiable information".

Then tick all three certifications:
- I do not sell or transfer user data to third parties, outside of the approved use cases.
- I do not use or transfer user data for purposes that are unrelated to my item's single purpose.
- I do not use or transfer user data to determine creditworthiness or for lending purposes.

**Privacy policy URL**: the public URL of `PRIVACY.md`.

## 3. Firefox Add-ons (addons.mozilla.org)

1. **Sign in** at the [Add-on Developer Hub](https://addons.mozilla.org/developers/). Free.
2. **Submit a New Add-on** → "On this site" (listed), or "On your own" (unlisted: signed for you to install, not shown in the store).
3. Upload the Firefox zip. Compatibility: Firefox for desktop only. The manifest declares no Android support because it hasn't been tested there. With Android ticked, AMO asks you on submit to confirm you tested on Firefox for Android. To add Android later, test it first, then add `"gecko_android": { "strict_min_version": "142.0" }` under `browser_specific_settings`.
4. **Source code?** Answer **No**. The code is plain, readable JavaScript, not minified, bundled or transpiled.
5. Listing: name, summary and description from `store/LISTING.md` (add the other locales afterwards). Category: Shopping. Support email or website. License. Privacy policy (paste `PRIVACY.md`). Screenshots: the `store/screenshots` images.
6. **Data collection**: the manifest declares `websiteContent` as required data. Mozilla counts any data handled "outside the add-on or the local browser" as transmitted, and that includes sending your listing back to Vinted. Firefox shows this at install time; no extra consent screen is needed.
7. **Notes to reviewer**: paste the text below.

### Notes to reviewer (AMO)

Chrome's test-instructions field allows only 500 characters: use the short version in `store/CHROME-FORM.md` there.

> This extension has a single content script (src/relist.js, not minified) that runs only on Vinted's own domains. It adds a "Relist" button to the user's own listings. It creates a new listing with the same data through Vinted's own web API, as Vinted's upload form does, then optionally deletes or hides the original.
>
> - The content script runs in the MAIN world. Its requests then go through the page's own fetch, with the user's existing session and Vinted's bot-protection wrapper, exactly like the site's own requests. There is no background script and there are no `permissions`.
> - Vinted's web client sends a static `X-CSRF-Token` header that is baked into its JS bundle. The extension reads that value from the page's own, already loaded bundle files (with a hard-coded fallback). It does not load or execute any remote code.
> - No data goes anywhere except to the Vinted site the user is on. There are no analytics and no third-party servers. localStorage on the Vinted origin keeps the user's last choice, recently relisted item IDs and relist timestamps (for a one-minute cooldown).
> - Nothing happens without a click. Writes are spaced out, it stops at once on HTTP 429 or a captcha challenge, and it never tries to solve or bypass a challenge.
> - Testing needs a Vinted account with an item. A real test creates a real listing. The repository has end-to-end tests against a mock of Vinted's API: `npm install && npm test` (Chromium) and `npm run test:firefox`.

## 4. Edge Add-ons (optional)

Microsoft Edge runs Chrome extensions. Register (free) for the Microsoft Edge program in Microsoft Partner Center and upload the **Chrome** zip with the same texts and images.

## 5. Updates

1. Bump the version in `manifest.json`, `package.json` **and** `src/relist.js` (`VERSION`). The build refuses mismatches.
2. Run the checks from step 1, then upload the new zips. Each update is reviewed again.
3. If Vinted changes its site, relisting fails with an error before anything is deleted. Fix it, test against the mock and the real site, and release an update.
