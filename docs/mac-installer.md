# Mac installer

GitHub builds the installers, so that each comes from a clean Mac and from exactly the code on `main`.

## Make a release

1. Raise `version` in `package.json` in a pull request (`npm version 0.1.3 --no-git-tag-version`), and update `.github/release-notes.md` if needed. Merge it.
2. The [Release workflow](../.github/workflows/release.yml) runs all tests on Linux, builds the `.dmg` on a Mac, installs it and tests it on Apple silicon and Intel, and puts it in a draft on the [releases page](https://github.com/brandenespinoza/dawley/releases). If anything fails, there is no draft.
3. Check the draft and publish it. Until then only people who can change the repository see it.

If a build failed for a reason outside the code, start the workflow again under **Actions > Release > Run workflow**. It replaces the draft, and never touches a published release.

Pull requests that change the app are built and tested in the same way, without making a draft. Every pull request runs the [tests](../.github/workflows/tests.yml) on Linux. None of this can publish anything or reach a secret, because anyone can open a pull request.

## Build it yourself

On a Mac:

```sh
npm ci
npm run dist:mac
node test/installed-ui.js dist/mac-universal/Dawley.app/Contents/MacOS/Dawley   # add --public to use the real network
node test/installed-pictures-ui.js dist/mac-universal/Dawley.app/Contents/MacOS/Dawley
```

This writes one `.dmg` to `dist/`, for both Apple silicon and Intel, macOS 13 or later. The settings are in `electron-builder.yml`.

## Good to know

- **It is not signed with an Apple Developer account**, so macOS blocks it the first time it is opened. The person has to allow it in **System Settings > Privacy & Security > Open Anyway**, within about an hour of trying to open it ([Apple's instructions](https://support.apple.com/guide/mac-help/mh40616/mac)). A Developer ID and notarization would remove this step.
- **New versions are installed by hand:** people quit the app and drag the new copy over the old one. Their communities stay, because they are in `~/Library/Application Support/p2p-community`. macOS asks for approval again.
- **Never change `appId`** once people have installed the app.
