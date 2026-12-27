# Mac installer

On a Mac:

```sh
npm ci
npm run dist:mac
node test/installed-ui.js dist/mac-universal/Dawley.app/Contents/MacOS/Dawley   # add --public to use the real network
node test/installed-pictures-ui.js dist/mac-universal/Dawley.app/Contents/MacOS/Dawley
```

This writes one `.dmg` to `dist/`, for both Apple silicon and Intel, macOS 13 or later. The settings are in `electron-builder.yml`.

- **It is not signed with an Apple Developer account**, so macOS blocks it the first time it is opened. The person has to allow it in **System Settings > Privacy & Security > Open Anyway**, within about an hour of trying to open it ([Apple's instructions](https://support.apple.com/guide/mac-help/mh40616/mac)). A Developer ID and notarization would remove this step.
- **New versions are installed by hand:** raise `version` in `package.json`, build, and send the new `.dmg`. People quit the app and drag the new copy over the old one. Their communities stay, because they are in `~/Library/Application Support/p2p-community`. macOS asks for approval again.
- **Never change `appId`** once people have installed the app.
