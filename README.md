# Aavant

Peer-to-peer community chat for the desktop. There is no chat server: the community lives on its members' devices, built on [Pear's peer-to-peer modules](https://docs.pears.com/p2p/).

## Run it

Needs Node.js 22 or later.

```sh
npm install
npm start
```

Choose **Start a community** to become its owner, then **Members > Invite people** for a code to share.

To try it with two people on one computer, start a second copy with its own storage folder:

```sh
npm start -- --storage /tmp/aavant-second
```

## Keep an always-on peer running

Messages travel directly between members, so somebody who has them must be online. Run this on any computer that stays on, such as a small server or a spare machine:

```sh
npm run peer -- --storage ./aavant-peer --invite <code>
```

It joins as a member named "Always-on peer", keeps a copy of every message and file, and lets invited people in at any hour. After the first run it needs only `--storage`. It can read the community's messages, so run it on a machine you trust.

## Roles

| | Owner | Admin | Mod | Member |
| --- | --- | --- | --- | --- |
| Post in rooms, comment, react, edit and delete own messages | yes | yes | yes | yes |
| Invite people | yes | yes | yes | |
| Delete messages and comments by members and mods | yes | yes | yes | |
| Remove members | yes | yes | yes | |
| Pin in rooms | yes | yes | yes | |
| Post and pin in channels | yes | yes | | |
| Create, edit and delete rooms and channels | yes | yes | | |
| Assign and unassign admins and mods, remove mods and admins | yes | yes | | |
| Transfer ownership | yes | | | |

Nobody can demote or remove the owner. A former owner becomes an admin.

These rules are enforced by every member's copy of the app, in `lib/rules.js`. A modified app can write whatever it likes to its own log, but everyone else ignores what its role does not allow.

## What privacy means here

- Messages, names and files are encrypted. Only members hold the keys.
- Removing someone replaces the community key and cancels open invites. They cannot read anything sent afterwards. They can still see that activity happens, and they keep what they already received.
- Deleting a message removes it from the app, and its files from every member's storage, but nobody can erase a copy that someone saved. The encrypted original also stays in the history that members store.
- New members can read past messages.
- Keys are stored unencrypted in the app's data folder, so protect the device itself.

## Known limits

- One device per person. Copying the data folder to a second device corrupts the member's log. **If the owner's device is lost, ownership is lost with it**, though admins can still run everything else.
- Files can be up to 100 MB each, ten to a message.
- There are no installers yet; it runs from source.
- Every member must run a version with the same rules. Changing `lib/rules.js` after launch needs a planned upgrade, because peers that disagree on the rules see different histories.

## How it is put together

| Folder | What it does |
| --- | --- |
| `lib/` | The community itself: rules, keys, files, connections. Runs on Bare and on Node.js, with no desktop code, so an Android app can reuse it. |
| `workers/` | Runs `lib/` in a Bare process beside the window |
| `electron/` | The window, file dialogs and the bridge between the two |
| `renderer/` | The interface: plain HTML, CSS and JavaScript, no build step |
| `bin/peer.js` | The always-on peer |

## Test

```sh
npm test          # rules, encryption, offline delivery and ownership, with several peers
npm run test:ui   # drives real app windows; on Linux without a screen, prefix with xvfb-run -a
```
