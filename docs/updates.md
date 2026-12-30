# Updates

An installed copy on a Mac or on Windows looks for a new version when it starts and every hour after that. It downloads the new version by itself and offers to restart. Without that, the new version is installed the next time the app quits. Copies that run from source don't update themselves.

## How it stays safe

- `update.json`, next to the installers in the [latest release](https://github.com/brandenespinoza/dawley/releases/latest), has the version, and for each installer the size, the SHA-256 and a signature. The file for the Mac is described at the top level, because copies from 0.1.3 on read only that, and the others under `files`. The signature covers the platform too.
- The app only installs a file that matches a signature made with the release key, and only a higher version. The public half of the key is in `package.json`, under `updates`.
- So GitHub, or somebody who gets into the GitHub account, can hold updates back but can't make the app run other code.
- GitHub sees the IP address of each copy that looks for an update. It sees nothing about people, communities or messages.

## The release key

`node bin/release.js key` makes it, once, in `~/.p2p-community-release/release-key.json`, locked with a password.

- **Keep a copy of the file and the password somewhere other than that computer.** If either is lost, no installed copy can update again, and everyone has to install the app by hand.
- Whoever has both can put any code on every member's computer.
- The key can be replaced only with an update that is signed with the old one.

## Releasing a version

GitHub builds the installers for Mac and Windows and puts them in a draft release. Then, on the Mac with the key, where [`gh`](https://cli.github.com) is signed in:

```sh
node bin/release.js publish 1.2.3
```

It downloads the draft, checks that the Mac app in it is complete and can update again later, asks for the password once, and adds the signatures. The Windows app was checked on GitHub, because a Mac can't open its installer. After you type `yes`, it offers the version to everyone. If it stops halfway, run it again.

It becomes a normal release, because the app does not see pre-releases. To only sign a file, use `node bin/release.js sign Dawley-1.2.3.dmg Dawley-1.2.3.exe`, which writes `update.json` beside them.

`node test/installed-update.js` checks on a Mac, or on Windows with `CI=true`, with a throwaway key and its own data, that an installed copy updates itself.

## Changing the community's rules

Members don't all update at the same moment. See `LEVEL` in `lib/rules.js` before changing anything there.

`npm test` compares the code with the last published version, which it downloads. It fails if the two read any operation in the tests differently before the community is at the new level, or if they can't be in one community. `DAWLEY_RELEASED=v0.3.0 npm test` compares with another version.
