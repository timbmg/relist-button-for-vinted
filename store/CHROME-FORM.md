# Chrome Web Store: what to enter, field by field

This follows the dashboard's order. Each file path below is relative to this project folder. In the Mac file picker, press `Cmd+Shift+G` and paste the path to go straight to the file.

## 1. Account (left menu → Account)

- **Trader status:** Non-trader.
- **Publisher name:** your choice. It's shown on the listing.
- **Contact email:** must be verified. I couldn't confirm whether Google shows it on a non-trader's listing. If you don't want your Gmail address visible, use a separate address here.

## 2. New item

**Items → New item**, then upload `dist/relist-button-for-vinted-<version>-chrome.zip`.

## 3. Store listing tab

| Field | Enter |
| --- | --- |
| Description | "English (en) → Description" in `store/LISTING.md` |
| Category | Shopping (in the Lifestyle group) |
| Language | English |
| Store icon | `icons/icon-128.png` |
| Global screenshots | `store/screenshots/en-1.png` … `en-4.png` |
| Localized screenshots | leave empty while English is selected |
| Small promo tile | `store/promo-small.png` |
| Marquee promo tile | `store/promo-marquee.png` (optional) |
| Official URL | leave empty |
| Homepage URL | `https://github.com/timbmg/relist-button-for-vinted` |
| Support URL | `https://github.com/timbmg/relist-button-for-vinted/issues` |
| Mature content | No |

The summary line comes from the extension itself, so there's no field for it.

Click **Save draft**.

**Other languages.** The language isn't chosen in the screenshots section. It's chosen in the dropdown at the top of the Store listing page, which offers the 5 languages in the extension package. For each of Deutsch, Français, Italiano and Nederlands:

1. Pick it in that dropdown.
2. Paste that language's description from `store/LISTING.md`.
3. Drop its 4 screenshots into **Localized screenshots** (`de-1…4`, `fr-1…4`, `it-1…4`, `nl-1…4`).
4. Click **Save draft**.

The promo tiles can't be localized, so the English ones are used everywhere. Google's documentation doesn't say whether a German visitor sees only the German screenshots or the German ones followed by the global English ones. Check the German listing once it's live.

## 4. Privacy tab

**Single purpose description**

```
Adds a "Relist" button to the user's own items on Vinted. When clicked, it creates a new listing with the same photos and details, then deletes, hides or keeps the original, as the user chooses.
```

**Host permission justification**

```
The extension's only code is a content script that must run on Vinted's websites. It shows the Relist button on the user's own items and calls Vinted's web API with the user's existing session to create the new listing. It runs on all Vinted country domains (vinted.de, vinted.fr, vinted.co.uk, …) so it works wherever the user sells, and on no other site. It requests no other permissions.
```

**Are you using remote code?** No, I am not using remote code.

**Data usage:**
- Tick only **Website content**.
- Tick all three certifications (no selling, no unrelated use, no creditworthiness).

**Privacy policy URL**

```
https://github.com/timbmg/relist-button-for-vinted/blob/main/PRIVACY.md
```

Click **Save draft**.

## 5. Distribution tab

- **Payments:** Free.
- **Visibility:** Public.
- **Regions:** all regions.

Click **Save draft**.

## 6. Test instructions tab

Leave the username and password fields empty. Vinted allows one account per person, so there is no test account to give, and your own login must not go to reviewers. Google says test credentials matter only when an item needs restricted or paid access, and that not giving any isn't held against you.

**Additional instructions** (488 of 500 characters):

```
No test account is provided: Vinted allows one account per person, and the extension only acts on the signed-in seller's own listings. To test, sign in on a Vinted site (e.g. vinted.de) with an account that has an active item. A Relist button appears on your item page and on your profile's item cards. It opens a dialog; confirming creates a real copy of the listing. Code is unminified (src/relist.js). Tests against a mock Vinted API: https://github.com/timbmg/relist-button-for-vinted
```

If you have a demo video of a real relist, replace the last sentence with `Real relist video: <link>`. A link of up to 76 characters fits. Keep that link out of this public repository, because the video shows your own Vinted listing.

## 7. Submit

Click **Submit for review**. If the dashboard asks whether to publish automatically once approved, either answer is fine. Review usually takes a few days, and often longer for a first item.

If a tab shows a red error that this sheet doesn't cover, send me a screenshot or the error text.
