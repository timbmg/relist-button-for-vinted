# Privacy policy: Relist Button for Vinted

_Last updated: 15 December 2026_

Relist Button for Vinted ("the extension") is a browser extension that adds a **Relist** button to your own items on Vinted. This policy explains what data it handles and where that data goes.

**In short:** the extension only talks to Vinted, the website you are using, and only to do what you asked for. Nothing is sent to the developer or to anyone else. There are no analytics, no tracking, no ads and no external servers.

## Where it runs

The extension runs only on Vinted's own websites (`vinted.<country>`, for example `www.vinted.de` or `www.vinted.co.uk`). It does not run on, read or change any other website.

## What it reads and sends, and when

The extension uses your existing Vinted login. It never sees or stores your password.

- **When you open the Relist dialog for an item**, it loads that item's details from Vinted: title, description, price, photos, category, brand, size, condition, colours, package size and similar listing fields.
- **When you click "Relist now"**, it downloads the item's photos from Vinted's image servers. It re-uploads them to Vinted and sends the listing details back to Vinted to create the new listing. If you chose to, it then asks Vinted to delete or hide the original.
- **On your own Vinted profile page, and when you open the Relist dialog on an item page**, it asks Vinted for your account ID and the list of your items. It uses that list only to tell which items can be relisted, meaning not sold, not reserved and not a draft.
- **When Vinted's answer to a relist is unclear** (for example a timeout), it asks Vinted for your account ID and your newest items, a few times, and again before "Try again" creates anything. This tells it whether the new listing was created, so you don't get a duplicate.

All of these requests go **only to Vinted**, over HTTPS, as part of the action you started. Vinted processes this data under its own privacy policy, which is linked at the bottom of every Vinted page.

## What it stores

The extension keeps a few small entries in your browser's local storage for the Vinted website. They never leave your browser through the extension:

| Entry | Purpose | Kept for |
| --- | --- | --- |
| `vintedRelist.afterRelist` | Your last choice: delete, hide or keep the original | Until you clear site data |
| `vintedRelist.relisted` | IDs of items you relisted and their new IDs, to warn before you relist the same item twice | 30 days per entry |
| `vintedRelist.history` | Times of your relists, for the one-minute break and the busy-day warning | 24 hours |
| `vintedRelist.pausedUntil` | When relisting may resume after Vinted limited requests | Until that time |
| `vintedRelist.unclear` | Photo IDs of a relist whose outcome Vinted left unclear, so "Try again" can check for that listing first | 24 hours |

This storage belongs to the Vinted website in your browser, so Vinted's own web pages could technically read it. It contains no personal details beyond item IDs and times. You can delete it at any time by clearing your browser's site data for Vinted.

## What it does not do

- It does not send any data to the developer or to any third party.
- It does not use analytics, tracking, advertising or fingerprinting.
- It does not load or run code from anywhere else. All its code ships inside the extension.
- It does not sell, share or transfer your data. It does not use it for anything other than relisting your items.
- It never acts on its own: every relist, deletion or hiding starts with your click.

## Changes

If this policy changes, the new version will be published at the same address with a new date above.

## Contact

Questions or concerns: please open an issue at <https://github.com/timbmg/relist-button-for-vinted/issues>.

_The extension is an independent, unofficial tool. It is not affiliated with, endorsed by or sponsored by Vinted. "Vinted" is a trademark of its owner._
