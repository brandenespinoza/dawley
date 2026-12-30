# Mac installer

GitHub builds the installers, so that each comes from a clean Mac and from exactly the code on `main`.

## Make a release

1. Raise `version` in `package.json` in a pull request (`npm version 0.1.3 --no-git-tag-version`), and update `.github/release-notes.md` if needed. Merge it.
2. The [Release workflow](../.github/workflows/release.yml) runs all tests on Linux and Windows, builds the `.dmg` on a Mac and the [`.exe` on Windows](windows-installer.md), installs and tests them on each kind of processor, and puts them in a draft on the [releases page](https://github.com/brandenespinoza/dawley/releases). If anything fails, there is no draft.
3. Sign the draft and publish it, as described in [Releasing a version](updates.md#releasing-a-version). Until then only people who can change the repository see it.

GitHub is sometimes short of Apple silicon machines and then cancels that test after 15 minutes. Open the run under **Actions** and choose **Re-run failed jobs**; it keeps the installer that it built.

If a build failed for a reason outside the code, start the workflow again under **Actions > Release > Run workflow**. It replaces the draft, and never touches a published release.

Pull requests that change the app are built and tested in the same way, without making a draft. Every pull request runs the [tests](../.github/workflows/tests.yml) on Linux and Windows. None of this can publish anything or reach a secret, because anyone can open a pull request.

## Build it yourself

On a Mac:

```sh
npm ci
npm run dist:mac
node test/installed-ui.js dist/mac-universal/Dawley.app/Contents/MacOS/Dawley   # add --public to use the real network
node test/installed-pictures-ui.js dist/mac-universal/Dawley.app/Contents/MacOS/Dawley
node test/installed-update.js   # builds two versions of its own
```

This writes one `.dmg` to `dist/`, for both Apple silicon and Intel, macOS 13 or later. The settings are in `electron-builder.yml`.

## Good to know

- **It is not signed with an Apple Developer account**, so macOS blocks it the first time it is opened. The person has to allow it in **System Settings > Privacy & Security > Open Anyway**, within about an hour of trying to open it ([Apple's instructions](https://support.apple.com/guide/mac-help/mh40616/mac)). A Developer ID and notarization would remove this step.
- **Installed copies update themselves** from 0.1.3 on, see [Updates](updates.md). 0.1.2 can't: people quit it and drag the new copy over the old one. Communities stay either way, because they are in `~/Library/Application Support/p2p-community`.
- **Never change `appId`** once people have installed the app.
