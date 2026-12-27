# Updates

An installed copy on a Mac looks for a new version when it starts and every hour after that. It downloads the new version by itself and offers to restart. Without that, the new version is installed the next time the app quits. An app that keeps a community available while it has no window restarts by itself, without a window. It tries that once for each version, and after that waits until somebody restarts or quits it. Copies that run from source don't update themselves.

## How it stays safe

- `update.json`, next to the installer in the [latest release](https://github.com/brandenespinoza/dawley/releases/latest), has the version, the size, the SHA-256 and a signature.
- The app only installs a file that matches a signature made with the release key, and only a higher version. The public half of the key is in `package.json`, under `updates`.
- So GitHub, or somebody who gets into the GitHub account, can hold updates back but can't make the app run other code.
- GitHub sees the IP address of each copy that looks for an update. It sees nothing about people, communities or messages.

## The release key

`node bin/release.js key` makes it, once, in `~/.p2p-community-release/release-key.json`, locked with a password.

- **Keep a copy of the file and the password somewhere other than that computer.** If either is lost, no installed copy can update again, and everyone has to install the app by hand.
- Whoever has both can put any code on every member's computer.
- The key can be replaced only with an update that is signed with the old one.

## Releasing a version

GitHub builds the installer and puts it in a draft release. Then, on the computer with the key, for version 1.2.3:

```sh
gh release download v1.2.3 --repo brandenespinoza/dawley --pattern '*.dmg'
node bin/release.js sign Dawley-1.2.3.dmg
gh release upload v1.2.3 update.json --repo brandenespinoza/dawley
gh release edit v1.2.3 --draft=false --latest --repo brandenespinoza/dawley
```

The last line offers it to everyone. It has to be a normal release, because the app does not see pre-releases.

`node test/installed-update.js` checks on a Mac, with a throwaway key and its own data, that an installed copy updates itself.

## Changing the community's rules

Members don't all update at the same moment. See `LEVEL` in `lib/rules.js` before changing anything there.
