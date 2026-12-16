# Automated releases

After the first release (done by hand, see [RELEASE.md](../RELEASE.md)), every new version can go to both stores from a version tag. The [Release workflow](../.github/workflows/release.yml) then:

1. runs all tests and the linter;
2. checks that the tag, the version in all files and the changelog agree;
3. builds both packages;
4. **Chrome:** uploads the package and submits it for review ([Chrome Web Store API v2](https://developer.chrome.com/docs/webstore/using-api));
5. **Firefox:** submits the version for review with `web-ext sign --channel=listed`, for Firefox desktop only, with the changelog entry as release notes. It then updates the listing's privacy policy if `PRIVACY.md` changed;
6. creates a GitHub release with both packages.

Google and Mozilla still review every version, and email you when it's live. Store texts, screenshots and the Chrome privacy tab are not touched: change those in the dashboards, which is rarely needed.

Each store step first asks the store whether it already has this version, and if so does nothing. So a failed run can simply be re-run.

## Every release

1. Add a section for the new version to [CHANGELOG.md](../CHANGELOG.md), for example `## 1.1.3` with `- ` bullets written for users. It is shown on the Firefox listing and on GitHub.
2. Bump, commit and tag (pushes nothing):

   ```bash
   npm run release -- patch
   ```

   Use `minor`, `major` or an exact version such as `1.2.0` instead of `patch` where it fits. This changes `package.json`, `package-lock.json`, `manifest.json` and `src/relist.js`, commits them with the changelog as "Release 1.1.3", and tags the commit `v1.1.3`. It refuses if the changelog has no entry for the new version or if anything else is uncommitted.

3. Push the commit and the tag. The tag starts the release:

   ```bash
   git push --follow-tags
   ```

4. Follow it under **Actions → Release** on GitHub. Each store job writes a one-line result into the run's summary.

**One store only:** on GitHub, open **Actions → Release → Run workflow**, pick the branch or tag under "Use workflow from", untick the store to leave out, and run. No GitHub release is made from a manual run.

## One-time setup

You do these steps yourself: they create credentials, which must never go through anyone else's hands. About 15 minutes.

### 1. Chrome: a service account

A service account is a Google account for programs. The Chrome Web Store lets one service account manage your items.

1. Open the [Google Cloud Console](https://console.cloud.google.com/) and create a project, for example "relist-button-release".
2. In **APIs & Services → Library**, search for "Chrome Web Store API" and click **Enable**.
3. In **IAM & Admin → Service accounts**, click **Create service account**. Give it a name such as "chrome-web-store". It needs no roles. Copy its email address.
4. Open the service account, then **Keys → Add key → Create new key → JSON**. A key file downloads. Keep it out of the project folder, and delete it after step 3 below.
5. In the [Chrome Web Store Developer Dashboard](https://chrome.google.com/webstore/devconsole), go to **Account**, add the service account's email under the service account setting and save.
6. In the dashboard, open **Publisher → Settings** and copy the **Publisher ID**.

If step 4 says key creation is disabled by an organization policy, your Google account belongs to a Google Workspace or Cloud organization; an admin has to allow it, or use a personal Google account's project.

### 2. Firefox: API credentials

Open [addons.mozilla.org → Manage API Keys](https://addons.mozilla.org/en-US/developers/addon/api/key/) and click **Generate new credentials**. Copy the **JWT issuer** (the key) and the **JWT secret**.

### 3. GitHub secrets

Run these in the project folder. Each command asks for the value (or reads the key file) and stores it encrypted on GitHub. Nothing is printed.

```bash
gh secret set CWS_SERVICE_ACCOUNT_KEY < ~/Downloads/YOUR-KEY-FILE.json
```

```bash
gh secret set CWS_PUBLISHER_ID
```

```bash
gh secret set AMO_API_KEY
```

```bash
gh secret set AMO_API_SECRET
```

Optional, for Mozilla's reviewers (only they see it; a secret, so it never shows in the public logs). Write the notes into a file outside the project, then:

```bash
gh secret set AMO_APPROVAL_NOTES < ~/reviewer-notes.txt
```

Then delete the JSON key file and the notes file.

### 4. Check

On GitHub, open **Actions → Check store credentials → Run workflow**. It signs in to both stores with the secrets and shows, in the run's summary, which versions each store holds. It uploads and changes nothing, so run it whenever you set or change a secret. A red job says what to fix (for example the service account not yet added in the Chrome dashboard, or a wrong publisher ID).

The **Tests** workflow runs on every push to `main` and on pull requests; it should be green.

## Good to know

- **Who can release:** anyone who can push a tag to this repository. Secrets are not available to pull requests from forks.
- **Firefox for Android** is never claimed: the workflow submits for Firefox desktop only and refuses a manifest that declares Android. Add Android by hand after testing on it (see RELEASE.md).
- **Chrome visibility:** if you change the visibility in the Chrome dashboard (public, unlisted, …), publish once by hand before the API can publish again (Google's rule).
- **A version still in review:** a store may refuse a new upload while the previous version is still waiting for review. Wait for the review, or cancel the pending submission in the store's dashboard.
- **Revoking access:** delete the key in Google Cloud (or the service account in the Chrome dashboard), and revoke the credentials on the Mozilla API key page. Then remove the GitHub secrets.
